<?php
/**
 * OWPD Companion - System & Updates Status Module
 * Version: 0.6.0-beta
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'rest_api_init', function () {
	register_rest_route( 'owpd/v1', '/status', array(
		'methods'             => 'GET',
		'callback'            => 'owpd_rest_get_status',
		'permission_callback' => 'owpd_check_admin_permission',
	) );
} );

/**
 * Liefert System- und Update-Status inklusive Übersetzungen und Bricks-Infos zurück.
 */
function owpd_rest_get_status() {
	require_once ABSPATH . 'wp-admin/includes/update.php';
	require_once ABSPATH . 'wp-admin/includes/plugin.php';

	$core_updates = get_site_transient( 'update_core' );
	$core_update  = false;
	$new_wp_ver   = '';

	if ( ! empty( $core_updates->updates ) ) {
		foreach ( $core_updates->updates as $upd ) {
			if ( isset( $upd->response ) && 'upgrade' === $upd->response ) {
				$core_update = true;
				$new_wp_ver  = $upd->current ?? '';
				break;
			}
		}
	}

	$plugin_updates_raw = get_plugin_updates();
	$plugins_updates    = array();
	foreach ( $plugin_updates_raw as $plugin_data ) {
		$plugins_updates[] = array(
			'name'        => $plugin_data->Name ?? '',
			'version'     => $plugin_data->Version ?? '',
			'new_version' => $plugin_data->update->new_version ?? '',
		);
	}

	$theme_updates_raw = get_theme_updates();
	$themes_updates    = array();
	foreach ( $theme_updates_raw as $theme_data ) {
		$themes_updates[] = array(
			'name'        => $theme_data->get( 'Name' ),
			'version'     => $theme_data->get( 'Version' ),
			'new_version' => $theme_data->update['new_version'] ?? '',
		);
	}

	$translation_updates_raw = wp_get_translation_updates();
	$translations_updates    = array();
	foreach ( $translation_updates_raw as $tr ) {
		$translations_updates[] = array(
			'type'     => $tr->type ?? 'core',
			'slug'     => $tr->slug ?? '',
			'language' => $tr->language ?? '',
			'version'  => $tr->version ?? '',
		);
	}

	$active_theme   = wp_get_theme();
	$template_slug  = strtolower( (string) $active_theme->get_template() );
	$bricks_active  = ( 'bricks' === $template_slug );
	$bricks_version = '';

	if ( $bricks_active ) {
		$parent_theme   = $active_theme->parent() ? $active_theme->parent() : $active_theme;
		$bricks_version = (string) $parent_theme->get( 'Version' );
	}

	return rest_ensure_response( array(
		'status'               => 'ok',
		'owpd_version'         => OWPD_VERSION,
		'wp_version'           => get_bloginfo( 'version' ),
		'php_version'          => PHP_VERSION,
		'core_update'          => $core_update,
		'new_wp_version'       => $new_wp_ver,
		'plugins_count'        => count( $plugins_updates ),
		'plugins_updates'      => $plugins_updates,
		'themes_count'         => count( $themes_updates ),
		'themes_updates'       => $themes_updates,
		'translations_count'   => count( $translations_updates ),
		'translations_updates' => $translations_updates,
		'bricks_active'        => $bricks_active,
		'bricks_version'       => $bricks_version,
	) );
}
