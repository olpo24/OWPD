<?php
/**
 * OWPD Companion - System, Updates & Installed Components Status Module
 * Version: 0.6.3-beta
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
 * Liefert System- und Update-Status sowie alle installierten Plugins & Themes
 * für den WPVulnerability Security Audit zurück.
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
	foreach ( $plugin_updates_raw as $plugin_file => $plugin_data ) {
		$slug = strpos( $plugin_file, '/' ) !== false
			? dirname( $plugin_file )
			: basename( $plugin_file, '.php' );

		$plugins_updates[] = array(
			'slug'        => $slug,
			'name'        => $plugin_data->Name ?? '',
			'version'     => $plugin_data->Version ?? '',
			'new_version' => $plugin_data->update->new_version ?? '',
		);
	}

	// Alle installierten Plugins erfassen (wichtig für Security-Audit auch ohne ausstehendes Update)
	$all_plugins_raw   = get_plugins();
	$installed_plugins = array();
	foreach ( $all_plugins_raw as $plugin_file => $plugin_data ) {
		$slug = strpos( $plugin_file, '/' ) !== false
			? dirname( $plugin_file )
			: basename( $plugin_file, '.php' );

		$installed_plugins[] = array(
			'slug'    => $slug,
			'name'    => $plugin_data['Name'] ?? $slug,
			'version' => $plugin_data['Version'] ?? '',
			'active'  => is_plugin_active( $plugin_file ),
		);
	}

	$theme_updates_raw = get_theme_updates();
	$themes_updates    = array();
	foreach ( $theme_updates_raw as $theme_slug => $theme_data ) {
		$themes_updates[] = array(
			'slug'        => (string) $theme_slug,
			'name'        => $theme_data->get( 'Name' ),
			'version'     => $theme_data->get( 'Version' ),
			'new_version' => $theme_data->update['new_version'] ?? '',
		);
	}

	// Alle installierten Themes erfassen
	$all_themes_raw   = wp_get_themes();
	$active_stylesheet = get_stylesheet();
	$active_template   = get_template();
	$installed_themes  = array();
	foreach ( $all_themes_raw as $theme_slug => $theme_obj ) {
		$slug_str = (string) $theme_slug;
		$installed_themes[] = array(
			'slug'    => $slug_str,
			'name'    => $theme_obj->get( 'Name' ),
			'version' => $theme_obj->get( 'Version' ),
			'active'  => ( $slug_str === $active_stylesheet || $slug_str === $active_template ),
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
		'installed_plugins'    => $installed_plugins,
		'themes_count'         => count( $themes_updates ),
		'themes_updates'       => $themes_updates,
		'installed_themes'     => $installed_themes,
		'translations_count'   => count( $translations_updates ),
		'translations_updates' => $translations_updates,
		'bricks_active'        => $bricks_active,
		'bricks_version'       => $bricks_version,
	) );
}
