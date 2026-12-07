<?php
/**
 * OWPD Companion - 1-Click Magic Login Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 0.6.4-beta
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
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
 * Erzeugt einen einmaligen, 30 Sekunden gültigen Auto-Login-Link.
 */
function owpd_rest_create_login_token() {
	$user_id = get_current_user_id();
	if ( ! $user_id ) {
		return new WP_Error( 'owpd_no_user', 'User not authenticated.', array( 'status' => 401 ) );
	}

	$ttl   = 30;
	$token = wp_generate_password( 48, false, false );
	set_transient( 'owpd_login_' . hash( 'sha256', $token ), $user_id, $ttl );

	$login_url = add_query_arg( array(
		'owpd_autologin' => $token,
	), admin_url() );

	return rest_ensure_response( array(
		'login_url'  => $login_url,
		'expires_in' => $ttl,
	) );
}

/**
 * Verarbeitet den Einmal-Login-Token atomar beim Aufruf von wp-admin.
 */
add_action( 'init', function () {
	if ( empty( $_GET['owpd_autologin'] ) ) {
		return;
	}

	global $wpdb;

	$token = sanitize_text_field( wp_unslash( $_GET['owpd_autologin'] ) );
	if ( strlen( $token ) !== 48 ) {
		wp_die( 'OWPD Login-Token ist ungültig.', 'OWPD Login', array( 'response' => 403 ) );
	}

	$token_hash = hash( 'sha256', $token );
	$key        = 'owpd_login_' . $token_hash;

	// Atomares Lock über Object-Cache (Redis/Memcached), falls aktiv
	if ( wp_using_ext_object_cache() ) {
		$lock_key = 'owpd_login_lock_' . $token_hash;
		if ( ! wp_cache_add( $lock_key, 1, 'owpd_login', 30 ) ) {
			wp_die( 'OWPD Login-Token wurde bereits verwendet.', 'OWPD Login', array( 'response' => 403 ) );
		}
	}

	$user_id = get_transient( $key );
	if ( ! $user_id ) {
		wp_die( 'OWPD Login-Token ist ungültig oder abgelaufen.', 'OWPD Login', array( 'response' => 403 ) );
	}

	// Atomares Konsumieren: Verhindert Race-Conditions bei parallelen Requests
	if ( ! wp_using_ext_object_cache() ) {
		$deleted = $wpdb->query(
			$wpdb->prepare(
				"DELETE FROM {$wpdb->options} WHERE option_name = %s",
				'_transient_' . $key
			)
		);
		delete_option( '_transient_timeout_' . $key );

		if ( (int) $deleted !== 1 ) {
			wp_die( 'OWPD Login-Token wurde bereits verwendet.', 'OWPD Login', array( 'response' => 403 ) );
		}
	} else {
		delete_transient( $key );
	}

	$user = get_user_by( 'id', (int) $user_id );
	if ( ! ( $user instanceof WP_User ) || ! user_can( $user, 'manage_options' ) ) {
		wp_die( 'OWPD Benutzerkonto ungültig.', 'OWPD Login', array( 'response' => 403 ) );
	}

	wp_clear_auth_cookie();
	wp_set_current_user( $user->ID );
	wp_set_auth_cookie( $user->ID, false );
	do_action( 'wp_login', $user->user_login, $user );

	wp_safe_redirect( admin_url() );
	exit;
}, 1 );
