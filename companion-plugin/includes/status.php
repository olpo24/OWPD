<?php
/**
 * OWPD Companion - System, Updates & Installed Components Status Module
  * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 0.6.5-beta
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
	register_rest_route( 'owpd/v1', '/status', array(
		'methods'             => 'GET',
		'callback'            => 'owpd_rest_get_status',
		'permission_callback' => 'owpd_check_admin_permission',
	) );
} );

// Status-Cache automatisch invalidieren, sobald Updates installiert oder Plugins/Themes geändert wurden
add_action( 'upgrader_process_complete', 'owpd_invalidate_status_cache' );
add_action( 'activated_plugin', 'owpd_invalidate_status_cache' );
add_action( 'deactivated_plugin', 'owpd_invalidate_status_cache' );
add_action( 'switch_theme', 'owpd_invalidate_status_cache' );

function owpd_invalidate_status_cache() {
	delete_transient( 'owpd_status_cache' );
}

/**
 * Liefert System- und Update-Status sowie alle installierten Plugins & Themes
 * für den WPVulnerability Security Audit zurück.
 */
function owpd_rest_get_status( ?WP_REST_Request $request = null ) {
	$force_refresh = $request && '1' === (string) $request->get_param( 'force' );
	$cache_key     = 'owpd_status_cache';

	if ( ! $force_refresh ) {
		$cached = get_transient( $cache_key );
		if ( is_array( $cached ) ) {
			return rest_ensure_response( $cached );
		}
	}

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

	// Plugin-Header nur EINMAL parsen und direkt mit dem update_plugins-Transient abgleichen
	$all_plugins_raw     = get_plugins();
	$plugin_update_trans = get_site_transient( 'update_plugins' );
	$update_responses    = ( is_object( $plugin_update_trans ) && ! empty( $plugin_update_trans->response ) && is_array( $plugin_update_trans->response ) )
		? $plugin_update_trans->response
		: array();

	$installed_plugins = array();
	$plugins_updates   = array();

	foreach ( $all_plugins_raw as $plugin_file => $plugin_data ) {
		$slug = strpos( $plugin_file, '/' ) !== false
			? dirname( $plugin_file )
			: basename( $plugin_file, '.php' );

		$name    = $plugin_data['Name'] ?? $slug;
		$version = $plugin_data['Version'] ?? '';

		$installed_plugins[] = array(
			'slug'    => $slug,
			'name'    => $name,
			'version' => $version,
			'active'  => is_plugin_active( $plugin_file ),
		);

		if ( isset( $update_responses[ $plugin_file ] ) && is_object( $update_responses[ $plugin_file ] ) ) {
			$new_ver = $update_responses[ $plugin_file ]->new_version ?? '';
			if ( '' !== $new_ver && version_compare( $new_ver, $version, '>' ) ) {
				$plugins_updates[] = array(
					'slug'        => $slug,
					'name'        => $name,
					'version'     => $version,
					'new_version' => $new_ver,
				);
			}
		}
	}

	// Themes nur einmal erfassen und gegen update_themes-Transient abgleichen
	$all_themes_raw     = wp_get_themes();
	$theme_update_trans = get_site_transient( 'update_themes' );
	$theme_responses    = ( is_object( $theme_update_trans ) && ! empty( $theme_update_trans->response ) && is_array( $theme_update_trans->response ) )
		? $theme_update_trans->response
		: array();

	$active_stylesheet = get_stylesheet();
	$active_template   = get_template();
	$installed_themes  = array();
	$themes_updates    = array();

	foreach ( $all_themes_raw as $theme_slug => $theme_obj ) {
		$slug_str = (string) $theme_slug;
		$name     = (string) $theme_obj->get( 'Name' );
		$version  = (string) $theme_obj->get( 'Version' );

		$installed_themes[] = array(
			'slug'    => $slug_str,
			'name'    => $name,
			'version' => $version,
			'active'  => ( $slug_str === $active_stylesheet || $slug_str === $active_template ),
		);

		if ( isset( $theme_responses[ $slug_str ] ) && is_array( $theme_responses[ $slug_str ] ) ) {
			$new_ver = $theme_responses[ $slug_str ]['new_version'] ?? '';
			if ( '' !== $new_ver && version_compare( $new_ver, $version, '>' ) ) {
				$themes_updates[] = array(
					'slug'        => $slug_str,
					'name'        => $name,
					'version'     => $version,
					'new_version' => $new_ver,
				);
			}
		}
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

	$payload = array(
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
	);

	set_transient( $cache_key, $payload, 5 * MINUTE_IN_SECONDS );

	return rest_ensure_response( $payload );
}
