<?php
/**
 * OWPD Companion - Authentication & CORS Module
 * Version: 0.6.5-beta
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

$GLOBALS['owpd_authenticated_via_header'] = false;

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
 * Einfaches IP-basiertes Rate-Limit für fehlgeschlagene Auth-Versuche (max. 10 in 5 Min).
 */
function owpd_auth_is_rate_limited() {
	$ip  = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
	$key = 'owpd_auth_fail_' . md5( $ip );
	return (int) get_transient( $key ) >= 10;
}

function owpd_auth_record_failure() {
	$ip    = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
	$key   = 'owpd_auth_fail_' . md5( $ip );
	$count = (int) get_transient( $key );
	set_transient( $key, $count + 1, 5 * MINUTE_IN_SECONDS );
}

function owpd_auth_clear_failures() {
	$ip  = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
	$key = 'owpd_auth_fail_' . md5( $ip );
	delete_transient( $key );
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

	if ( owpd_auth_is_rate_limited() ) {
		return $user_id;
	}

	$auth_header = $_SERVER['HTTP_X_OWPD_AUTHORIZATION']
		?? $_SERVER['HTTP_AUTHORIZATION']
		?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION']
		?? '';

	if ( stripos( $auth_header, 'Basic ' ) !== 0 ) {
		return $user_id;
	}

	$decoded = base64_decode( substr( $auth_header, 6 ), true );
	if ( ! $decoded || strpos( $decoded, ':' ) === false ) {
		return $user_id;
	}

	list( $username, $password ) = explode( ':', $decoded, 2 );
	$password = preg_replace( '/\s+/', '', $password );

	if ( is_email( $username ) ) {
		$user_obj = get_user_by( 'email', $username );
		if ( $user_obj instanceof WP_User ) {
			$username = $user_obj->user_login;
		}
	}

	remove_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );
	$user = wp_authenticate_application_password( null, $username, $password );
	add_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );

	if ( $user instanceof WP_User ) {
		owpd_auth_clear_failures();
		$GLOBALS['owpd_authenticated_via_header'] = true;
		return $user->ID;
	}

	owpd_auth_record_failure();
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

/**
 * Zentrale Berechtigungsprüfung für OWPD REST-Endpoints.
 *
 * @param WP_REST_Request|null $request
 * @param bool                 $require_super_admin Auf Multisite is_super_admin() erzwingen.
 * @return true|WP_Error
 */
function owpd_check_admin_permission( WP_REST_Request $request = null, $require_super_admin = false ) {
	if ( owpd_auth_is_rate_limited() ) {
		return new WP_Error( 'owpd_rate_limited', 'Too many failed authentication attempts. Please try again later.', array( 'status' => 429 ) );
	}

	// 1. Falls bereits über Cookie oder determine_current_user eingeloggt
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

	$decoded = base64_decode( substr( $auth_header, 6 ), true );
	if ( ! $decoded || strpos( $decoded, ':' ) === false ) {
		return new WP_Error( 'owpd_invalid_header', 'Authorization header could not be decoded.', array( 'status' => 401 ) );
	}

	list( $username, $password ) = explode( ':', $decoded, 2 );
	$password = preg_replace( '/\s+/', '', $password );

	if ( is_email( $username ) ) {
		$user_obj = get_user_by( 'email', $username );
		if ( $user_obj instanceof WP_User ) {
			$username = $user_obj->user_login;
		}
	}

	$user = wp_authenticate_application_password( null, $username, $password );

	if ( is_wp_error( $user ) || ! ( $user instanceof WP_User ) ) {
		owpd_auth_record_failure();
		return new WP_Error( 'owpd_auth_failed', 'Authentication failed.', array( 'status' => 401 ) );
	}

	owpd_auth_clear_failures();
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
function owpd_check_super_admin_permission( WP_REST_Request $request = null ) {
	return owpd_check_admin_permission( $request, true );
}
