<?php
/**
 * OWPD Companion - Authentication & CORS Module
 * Version: 0.6.3-beta
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

$GLOBALS['owpd_authenticated_via_header'] = false;

/**
 * Stellt sicher, dass Application Passwords auf HTTPS-Seiten verfügbar bleiben.
 */
add_filter( 'wp_is_application_passwords_available', '__return_true', 99 );

/**
 * Authentifizierung über X-OWPD-Authorization (Priorität 5, vor WP-Standard-Auth),
 * damit Webserver/Proxies (PHP-FPM/FastCGI/Nginx) den Header nicht verwerfen können.
 */
function owpd_determine_current_user( $user_id ) {
	if ( ! empty( $user_id ) ) {
		return $user_id;
	}

	$request_uri = $_SERVER['REQUEST_URI'] ?? '';
	if ( strpos( $request_uri, 'owpd/v1' ) === false && strpos( $request_uri, 'owpd%2Fv1' ) === false ) {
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
		$GLOBALS['owpd_authenticated_via_header'] = true;
		return $user->ID;
	}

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
 * Zentrale Berechtigungsprüfung für alle OWPD REST-Endpoints inklusive WP_REST_Request-Fallback.
 *
 * @param WP_REST_Request|null $request
 * @return true|WP_Error
 */
function owpd_check_admin_permission( WP_REST_Request $request = null ) {
	// 1. Falls bereits über Cookie oder determine_current_user eingeloggt
	if ( is_user_logged_in() ) {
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

	if ( is_wp_error( $user ) ) {
		return new WP_Error(
			'owpd_auth_failed',
			'Application Password invalid: ' . $user->get_error_message(),
			array( 'status' => 401 )
		);
	}

	if ( ! ( $user instanceof WP_User ) ) {
		return new WP_Error( 'owpd_auth_failed', 'User authentication failed.', array( 'status' => 401 ) );
	}

	wp_set_current_user( $user->ID );

	if ( ! current_user_can( 'manage_options' ) ) {
		return new WP_Error( 'owpd_no_capability', 'Administrator privileges required.', array( 'status' => 403 ) );
	}

	return true;
}
