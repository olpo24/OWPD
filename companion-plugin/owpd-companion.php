<?php
/**
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version:     1.2.0
 * Author:      Ole Poetter
 * Author URI:  https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'OWPD_VERSION', '1.2.0' );
define( 'OWPD_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );

// Module laden (filemanager früh laden, damit der Shutdown-Rollback-Handler aktiv ist)
require_once OWPD_PLUGIN_DIR . 'includes/auth.php';
require_once OWPD_PLUGIN_DIR . 'includes/pairing.php';
require_once OWPD_PLUGIN_DIR . 'includes/filemanager.php';
require_once OWPD_PLUGIN_DIR . 'includes/status.php';
require_once OWPD_PLUGIN_DIR . 'includes/updater.php';
require_once OWPD_PLUGIN_DIR . 'includes/login.php';
require_once OWPD_PLUGIN_DIR . 'includes/backup.php';

// GitHub Release Daten gecacht abrufen (6 Stunden Transient)
function owpd_get_latest_github_release() {
	$cache_key = 'owpd_github_latest_release';
	$cached    = get_site_transient( $cache_key );
	if ( is_array( $cached ) ) {
		return $cached;
	}

	$response = wp_remote_get(
		'https://api.github.com/repos/olpo24/OWPD/releases/latest',
		array(
			'timeout' => 10,
			'headers' => array(
				'Accept'     => 'application/vnd.github+json',
				'User-Agent' => 'OWPD-Companion/' . OWPD_VERSION,
			),
		)
	);

	if ( is_wp_error( $response ) || 200 !== wp_remote_retrieve_response_code( $response ) ) {
		// Bei API-Fehler 15 Minuten negativ cachen, damit das WP-Backend nicht ausgebremst wird
		set_site_transient( $cache_key, array( 'error' => true ), 15 * MINUTE_IN_SECONDS );
		return array( 'error' => true );
	}

	$data = json_decode( wp_remote_retrieve_body( $response ), true );
	if ( empty( $data['tag_name'] ) || empty( $data['assets'] ) || ! is_array( $data['assets'] ) ) {
		set_site_transient( $cache_key, array( 'error' => true ), 15 * MINUTE_IN_SECONDS );
		return array( 'error' => true );
	}

	$zip_url = '';
	foreach ( $data['assets'] as $asset ) {
		if ( isset( $asset['name'], $asset['browser_download_url'] ) && 'owpd-companion.zip' === $asset['name'] ) {
			$zip_url = esc_url_raw( $asset['browser_download_url'] );
			break;
		}
	}

	$release = array(
		'version'      => ltrim( (string) $data['tag_name'], 'vV' ),
		'zip_url'      => $zip_url,
		'published_at' => $data['published_at'] ?? '',
		'changelog'    => $data['body'] ?? '',
		'html_url'     => $data['html_url'] ?? 'https://github.com/olpo24/OWPD/releases',
	);

	set_site_transient( $cache_key, $release, 6 * HOUR_IN_SECONDS );
	return $release;
}

// 1. Update-Check in WordPress einhängen
add_filter( 'pre_set_site_transient_update_plugins', function ( $transient ) {
	if ( empty( $transient->checked ) ) {
		return $transient;
	}

	$release = owpd_get_latest_github_release();
	if ( ! empty( $release['error'] ) || empty( $release['version'] ) || empty( $release['zip_url'] ) ) {
		return $transient;
	}

	if ( version_compare( $release['version'], OWPD_VERSION, '>' ) ) {
		$plugin_slug = plugin_basename( __FILE__ ); // z. B. owpd-companion/owpd-companion.php

		$transient->response[ $plugin_slug ] = (object) array(
			'slug'        => 'owpd-companion',
			'plugin'      => $plugin_slug,
			'new_version' => $release['version'],
			'url'         => $release['html_url'],
			'package'     => $release['zip_url'],
			'icons'       => array(
				'svg' => 'https://raw.githubusercontent.com/olpo24/OWPD/main/companion-plugin/assets/icon-256x256.svg',
				'1x'  => 'https://raw.githubusercontent.com/olpo24/OWPD/main/companion-plugin/assets/icon-128x128.png',
			),
		);
	}

	return $transient;
} );

// 2. Plugin-Details-Modal ("Details anzeigen") im WP-Backend befüllen
add_filter( 'plugins_api', function ( $result, $action, $args ) {
	if ( 'plugin_information' !== $action || empty( $args->slug ) || 'owpd-companion' !== $args->slug ) {
		return $result;
	}

	$release = owpd_get_latest_github_release();
	if ( ! empty( $release['error'] ) ) {
		return $result;
	}

	return (object) array(
		'name'          => 'OWPD Companion',
		'slug'          => 'owpd-companion',
		'version'       => $release['version'],
		'author'        => '<a href="https://olpo.de">Ole Poetter</a>',
		'homepage'      => 'https://owpd.olpo.de',
		'last_updated'  => $release['published_at'],
		'download_link' => $release['zip_url'],
		'sections'      => array(
			'description' => 'Lightweight modular REST API companion for Olpo\'s WordPressDock (OWPD) browser extension.',
			'changelog'   => nl2br( esc_html( $release['changelog'] ) ),
		),
	);
}, 10, 3 );

// 3. Cache leeren, wenn unter "Aktualisierungen -> Erneut prüfen" geklickt wird
add_action( 'load-update-core.php', function () {
	if ( isset( $_GET['force-check'] ) ) {
		delete_site_transient( 'owpd_github_latest_release' );
	}
} );

// 4. Stellt sicher, dass der entpackte Plugin-Ordner beim Update immer exakt "owpd-companion" heißt
add_filter( 'upgrader_source_selection', function ( $source, $remote_source, $upgrader, $hook_extra ) {
	if ( empty( $hook_extra['plugin'] ) || plugin_basename( __FILE__ ) !== $hook_extra['plugin'] ) {
		return $source;
	}

	global $wp_filesystem;
	$corrected_source = trailingslashit( $remote_source ) . 'owpd-companion/';

	if ( $source !== $corrected_source && $wp_filesystem && $wp_filesystem->move( $source, $corrected_source ) ) {
		return $corrected_source;
	}

	return $source;
}, 10, 4 );
