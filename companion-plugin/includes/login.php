<?php
/**
 * OWPD Companion - 1-Click Magic Login Module
 * Version: 0.6.0-beta
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/login-token', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_create_login_token',
		'permission_callback' => 'owpd_check_admin_permission',
	) );
} );

/**
 * Erzeugt einen einmaligen, 60 Sekunden gültigen Auto-Login-Link.
 */
function owpd_rest_create_login_token() {
	$user_id = get_current_user_id();
	if ( ! $user_id ) {
		return new WP_Error( 'owpd_no_user', 'User not authenticated.', array( 'status' => 401 ) );
	}

	$token = wp_generate_password( 48, false, false );
	set_transient( 'owpd_login_' . hash( 'sha256', $token ), $user_id, 60 );

	$login_url = add_query_arg( array(
		'owpd_autologin' => $token,
	), admin_url() );

	return rest_ensure_response( array(
		'login_url'  => $login_url,
		'expires_in' => 60,
	) );
}

/**
 * Verarbeitet den Einmal-Login-Token beim Aufruf von wp-admin.
 */
add_action( 'init', function () {
	if ( empty( $_GET['owpd_autologin'] ) ) {
		return;
	}

	$token   = sanitize_text_field( wp_unslash( $_GET['owpd_autologin'] ) );
	$key     = 'owpd_login_' . hash( 'sha256', $token );
	$user_id = get_transient( $key );

	if ( ! $user_id ) {
		wp_die( 'OWPD Login-Token ist ungültig oder abgelaufen.', 'OWPD Login', array( 'response' => 403 ) );
	}

	delete_transient( $key );

	wp_clear_auth_cookie();
	wp_set_current_user( (int) $user_id );
	wp_set_auth_cookie( (int) $user_id, true );

	wp_safe_redirect( admin_url() );
	exit;
}, 1 );
