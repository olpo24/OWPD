<?php
/**
 * OWPD Companion - Authentication & CORS Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.2.0
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

$GLOBALS['owpd_authenticated_via_header'] = false;
$GLOBALS['owpd_auth_failure_recorded']    = false;

/**
 * Prüft, ob der aktuelle Request tatsächlich an einen OWPD REST-Endpoint gerichtet ist.
 */
function owpd_is_owpd_rest_request() {
	if ( ! defined( 'REST_REQUEST' ) || ! REST_REQUEST ) {
		return false;
	}

	$request_uri = $_SERVER['REQUEST_URI'] ?? '';
	$path        = (string) parse_url( $request_uri, PHP_URL_PATH );
	$rest_prefix = '/' . trim( rest_get_url_prefix(), '/' ) . '/owpd/v1';

	if ( strpos( $path, $rest_prefix ) !== false ) {
		return true;
	}

	// Fallback für Permalink-freie ?rest_route=/owpd/v1/... Aufrufe
	if ( isset( $_GET['rest_route'] ) && is_string( $_GET['rest_route'] ) ) {
		$route = '/' . ltrim( wp_unslash( $_GET['rest_route'] ), '/' );
		return strpos( $route, '/owpd/v1' ) === 0;
	}

	return false;
}

/**
 * Prüft, ob ein Origin zu einer Browser-Extension (Chrome/Edge/Firefox) gehört
 * und sendet valide CORS-Header (WordPress' esc_url_raw() filtert chrome-extension:// sonst zu '' heraus).
 */
function owpd_maybe_send_cors_headers() {
	$origin = isset( $_SERVER['HTTP_ORIGIN'] ) ? trim( (string) $_SERVER['HTTP_ORIGIN'] ) : '';
	if ( preg_match( '/^(chrome-extension|moz-extension):\/\/[a-zA-Z0-9_-]+$/', $origin ) ) {
		header( 'Access-Control-Allow-Origin: ' . $origin );
		header( 'Access-Control-Allow-Credentials: true' );
		header( 'Access-Control-Allow-Methods: GET, POST, OPTIONS' );
		header( 'Access-Control-Allow-Headers: Authorization, X-OWPD-Authorization, Content-Type, Accept, Range' );
		header( 'Vary: Origin', false );
	}
}

/**
 * Preflight (OPTIONS) für OWPD-Endpoints frühzeitig mit validen CORS-Headern beantworten.
 */
add_action( 'init', function () {
	if ( 'OPTIONS' !== ( $_SERVER['REQUEST_METHOD'] ?? '' ) ) {
		return;
	}

	$request_uri = $_SERVER['REQUEST_URI'] ?? '';
	if ( false === strpos( $request_uri, '/owpd/v1' ) && false === strpos( $request_uri, 'rest_route=/owpd/v1' ) ) {
		return;
	}

	owpd_maybe_send_cors_headers();
	status_header( 204 );
	exit;
}, 1 );

/**
 * Ermittelt die Client-IP sicher (standardmäßig REMOTE_ADDR, konfigurierbar für Reverse-Proxies).
 */
function owpd_auth_get_client_ip() {
	$remote_addr = isset( $_SERVER['REMOTE_ADDR'] ) ? trim( (string) $_SERVER['REMOTE_ADDR'] ) : 'unknown';

	/**
	 * Erlaubt Seitenbetreibern hinter Reverse-Proxies (Cloudflare, Nginx, Load Balancer),
	 * eigene Proxy-Logik oder vertrauenswürdige Proxy-IPs zu definieren.
	 */
	$trusted_proxies = apply_filters( 'owpd_auth_trusted_proxies', array() );
	$client_ip       = $remote_addr;

	if ( ! empty( $trusted_proxies ) && in_array( $remote_addr, (array) $trusted_proxies, true ) ) {
		foreach ( array( 'HTTP_CF_CONNECTING_IP', 'HTTP_X_REAL_IP', 'HTTP_X_FORWARDED_FOR' ) as $header ) {
			if ( ! empty( $_SERVER[ $header ] ) ) {
				$raw_list  = explode( ',', (string) $_SERVER[ $header ] );
				$candidate = trim( $raw_list[0] );
				if ( filter_var( $candidate, FILTER_VALIDATE_IP ) ) {
					$client_ip = $candidate;
					break;
				}
			}
		}
	}

	return (string) apply_filters( 'owpd_auth_client_ip', $client_ip, $remote_addr );
}

/**
 * Erzeugt den Rate-Limit-Key auf Basis von Client-IP + normalisiertem Benutzernamen.
 */
function owpd_auth_rate_limit_key( $username = '' ) {
	$ip        = owpd_auth_get_client_ip();
	$user_norm = strtolower( trim( (string) $username ) );
	return 'owpd_auth_fail_' . md5( $ip . '|' . $user_norm );
}

/**
 * Prüft das Rate-Limit für fehlgeschlagene Auth-Versuche (max. 10 in 5 Min. pro IP + Username).
 */
function owpd_auth_is_rate_limited( $username = '' ) {
	$key = owpd_auth_rate_limit_key( $username );
	return (int) get_transient( $key ) >= 10;
}

/**
 * Zählt einen fehlgeschlagenen Auth-Versuch maximal 1× pro HTTP-Request.
 */
function owpd_auth_record_failure( $username = '' ) {
	if ( ! empty( $GLOBALS['owpd_auth_failure_recorded'] ) ) {
		return;
	}
	$GLOBALS['owpd_auth_failure_recorded'] = true;

	$key   = owpd_auth_rate_limit_key( $username );
	$count = (int) get_transient( $key );
	set_transient( $key, $count + 1, 5 * MINUTE_IN_SECONDS );
}

function owpd_auth_clear_failures( $username = '' ) {
	$key = owpd_auth_rate_limit_key( $username );
	delete_transient( $key );
}

/**
 * Dekodiert Basic-Auth-Credentials aus dem Header und löst E-Mail-Logins auf.
 *
 * @return array{username: string, raw_username: string, password: string}|null
 */
function owpd_auth_parse_basic_header( $auth_header ) {
	if ( empty( $auth_header ) || stripos( $auth_header, 'Basic ' ) !== 0 ) {
		return null;
	}

	$decoded = base64_decode( substr( $auth_header, 6 ), true );
	if ( ! $decoded || strpos( $decoded, ':' ) === false ) {
		return null;
	}

	list( $raw_username, $password ) = explode( ':', $decoded, 2 );
	$password = preg_replace( '/\s+/', '', $password );
	$username = $raw_username;

	if ( is_email( $username ) ) {
		$user_obj = get_user_by( 'email', $username );
		if ( $user_obj instanceof WP_User ) {
			$username = $user_obj->user_login;
		}
	}

	return array(
		'username'     => $username,
		'raw_username' => $raw_username,
		'password'     => $password,
	);
}

/**
 * Authentifizierung über X-OWPD-Authorization (Priorität 5, vor WP-Standard-Auth),
 * damit Webserver/Proxies (PHP-FPM/FastCGI/Nginx) den Header nicht verwerfen können.
 */
function owpd_determine_current_user( $user_id ) {
	if ( ! empty( $user_id ) ) {
		return $user_id;
	}

	if ( ! owpd_is_owpd_rest_request() ) {
		return $user_id;
	}

	$auth_header = $_SERVER['HTTP_X_OWPD_AUTHORIZATION']
		?? $_SERVER['HTTP_AUTHORIZATION']
		?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION']
		?? '';

	$creds = owpd_auth_parse_basic_header( $auth_header );
	if ( $creds === null ) {
		return $user_id;
	}

	if ( owpd_auth_is_rate_limited( $creds['raw_username'] ) || owpd_auth_is_rate_limited( $creds['username'] ) ) {
		return $user_id;
	}

	remove_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );
	$user = wp_authenticate_application_password( null, $creds['username'], $creds['password'] );
	add_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );

	if ( $user instanceof WP_User ) {
		owpd_auth_clear_failures( $creds['raw_username'] );
		owpd_auth_clear_failures( $creds['username'] );
		$GLOBALS['owpd_authenticated_via_header'] = true;
		return $user->ID;
	}

	owpd_auth_record_failure( $creds['raw_username'] );
	return $user_id;
}
add_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );

/**
 * Verhindert, dass nachgelagerte Core- oder Security-Plugin-Filter einen
 * bereits über X-OWPD-Authorization verifizierten Request nachträglich auf 401 setzen.
 */
add_filter( 'rest_authentication_errors', function ( $result ) {
	if ( ! empty( $GLOBALS['owpd_authenticated_via_header'] ) ) {
		return true;
	}
	return $result;
}, 99 );

/**
 * CORS-Header für Chrome/Edge Extension Requests freigeben.
 */
add_filter( 'rest_allowed_cors_headers', function ( $allow_headers ) {
	$allow_headers[] = 'Authorization';
	$allow_headers[] = 'X-OWPD-Authorization';
	return $allow_headers;
} );

add_filter( 'rest_pre_serve_request', function ( $served, $result, $request, $server ) {
	if ( owpd_is_owpd_rest_request() ) {
		owpd_maybe_send_cors_headers();
	}
	return $served;
}, 10, 4 );

/**
 * Zentrale Berechtigungsprüfung für OWPD REST-Endpoints.
 *
 * @param WP_REST_Request|null $request
 * @param bool                 $require_super_admin Auf Multisite is_super_admin() erzwingen.
 * @return true|WP_Error
 */
function owpd_check_admin_permission( ?WP_REST_Request $request = null, $require_super_admin = false ) {
	// 1. Bereits über Cookie oder determine_current_user eingeloggt (kein 429 für Cookie-Sessions)
	if ( is_user_logged_in() ) {
		if ( $require_super_admin && is_multisite() && ! is_super_admin() ) {
			return new WP_Error( 'owpd_no_capability', 'Network Super Admin privileges required.', array( 'status' => 403 ) );
		}
		if ( ! current_user_can( 'manage_options' ) ) {
			return new WP_Error( 'owpd_no_capability', 'Administrator privileges required.', array( 'status' => 403 ) );
		}
		return true;
	}

	// 2. Fallback: Header direkt aus dem WP_REST_Request-Objekt oder $_SERVER auslesen
	$auth_header = '';
	if ( $request instanceof WP_REST_Request ) {
		$auth_header = $request->get_header( 'x_owpd_authorization' );
		if ( empty( $auth_header ) ) {
			$auth_header = $request->get_header( 'authorization' );
		}
	}

	if ( empty( $auth_header ) ) {
		$auth_header = $_SERVER['HTTP_X_OWPD_AUTHORIZATION']
			?? $_SERVER['HTTP_AUTHORIZATION']
			?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION']
			?? '';
	}

	if ( empty( $auth_header ) || stripos( $auth_header, 'Basic ' ) !== 0 ) {
		return new WP_Error( 'owpd_missing_auth', 'Authentication required.', array( 'status' => 401 ) );
	}

	$creds = owpd_auth_parse_basic_header( $auth_header );
	if ( $creds === null ) {
		return new WP_Error( 'owpd_invalid_header', 'Authorization header could not be decoded.', array( 'status' => 401 ) );
	}

	if ( owpd_auth_is_rate_limited( $creds['raw_username'] ) || owpd_auth_is_rate_limited( $creds['username'] ) ) {
		return new WP_Error( 'owpd_rate_limited', 'Too many failed authentication attempts. Please try again later.', array( 'status' => 429 ) );
	}

	$user = wp_authenticate_application_password( null, $creds['username'], $creds['password'] );

	if ( is_wp_error( $user ) || ! ( $user instanceof WP_User ) ) {
		owpd_auth_record_failure( $creds['raw_username'] );
		return new WP_Error( 'owpd_auth_failed', 'Authentication failed.', array( 'status' => 401 ) );
	}

	owpd_auth_clear_failures( $creds['raw_username'] );
	owpd_auth_clear_failures( $creds['username'] );
	wp_set_current_user( $user->ID );

	if ( $require_super_admin && is_multisite() && ! is_super_admin( $user->ID ) ) {
		return new WP_Error( 'owpd_no_capability', 'Network Super Admin privileges required.', array( 'status' => 403 ) );
	}

	if ( ! current_user_can( 'manage_options' ) ) {
		return new WP_Error( 'owpd_no_capability', 'Administrator privileges required.', array( 'status' => 403 ) );
	}

	return true;
}

/**
 * Berechtigungsprüfung für systemweite Operationen (File Manager, DB-Dump auf Multisite).
 */
function owpd_check_super_admin_permission( ?WP_REST_Request $request = null ) {
	return owpd_check_admin_permission( $request, true );
}
