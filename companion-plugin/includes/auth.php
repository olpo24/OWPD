<?php
/**
 * OWPD Companion - Authentication & CORS Module
 * Version: 0.6.0-beta
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Stellt sicher, dass Application Passwords auf HTTPS-Seiten verfügbar bleiben.
 */
add_filter( 'wp_is_application_passwords_available', '__return_true', 99 );

/**
 * Authentifizierung über X-OWPD-Authorization (Priorität 5, vor WP-Standard-Auth),
 * damit Webserver/Proxies (PHP-FPM/FastCGI/Nginx) den Header nicht verwerfen.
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
		return $user->ID;
	}

	return $user_id;
}
add_filter( 'determine_current_user', 'owpd_determine_current_user', 5 );

/**
 * CORS-Header für Chrome/Edge Extension Requests freigeben.
 */
add_filter( 'rest_allowed_cors_headers', function ( $allow_headers ) {
	$allow_headers[] = 'Authorization';
	$allow_headers[] = 'X-OWPD-Authorization';
	return $allow_headers;
} );

/**
 * Zentrale Berechtigungsprüfung für alle OWPD REST-Endpoints.
 */
function owpd_check_admin_permission() {
	if ( ! is_user_logged_in() ) {
		return new WP_Error( 'owpd_missing_auth', 'Authentication required.', array( 'status' => 401 ) );
	}
	if ( ! current_user_can( 'manage_options' ) ) {
		return new WP_Error( 'owpd_no_capability', 'Administrator privileges required.', array( 'status' => 403 ) );
	}
	return true;
}
