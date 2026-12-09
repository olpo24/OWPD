<?php
/**
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version:     0.6.5-beta
 * Author:      Ole Poetter
 * Author URI:  https://olpo.de
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'OWPD_VERSION', '0.6.5-beta' );
define( 'OWPD_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );

// Module laden (filemanager früh laden, damit der Shutdown-Rollback-Handler aktiv ist)
require_once OWPD_PLUGIN_DIR . 'includes/auth.php';
require_once OWPD_PLUGIN_DIR . 'includes/filemanager.php';
require_once OWPD_PLUGIN_DIR . 'includes/status.php';
require_once OWPD_PLUGIN_DIR . 'includes/login.php';
require_once OWPD_PLUGIN_DIR . 'includes/backup.php';

// GitHub Auto-Update via Plugin Update Checker (YahnisElsts/plugin-update-checker)
$owpd_puc_file = OWPD_PLUGIN_DIR . 'plugin-update-checker/plugin-update-checker.php';
if ( file_exists( $owpd_puc_file ) ) {
	require_once $owpd_puc_file;

	if ( class_exists( '\YahnisElsts\PluginUpdateChecker\v5\PucFactory' ) ) {
		$owpd_update_checker = \YahnisElsts\PluginUpdateChecker\v5\PucFactory::buildUpdateChecker(
			'https://github.com/olpo24/OWPD/',
			__FILE__,
			'owpd-companion'
		);

		// Ausschließlich das gebaute Plugin-Asset (owpd-companion.zip) statt des kompletten Repos laden
		$owpd_update_checker->getVcsApi()->enableReleaseAssets( '/^owpd-companion\.zip$/i' );
	}
}

// Stellt sicher, dass der entpackte Plugin-Ordner beim Update immer exakt "owpd-companion" heißt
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
