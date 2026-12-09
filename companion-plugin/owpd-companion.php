<?php
/**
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

define( 'OWPD_VERSION', '0.6.5-beta' );
define( 'OWPD_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );

// Module laden (filemanager früh laden, damit der Shutdown-Rollback-Handler aktiv ist)
require_once OWPD_PLUGIN_DIR . 'includes/auth.php';
require_once OWPD_PLUGIN_DIR . 'includes/filemanager.php';
require_once OWPD_PLUGIN_DIR . 'includes/status.php';
require_once OWPD_PLUGIN_DIR . 'includes/login.php';
require_once OWPD_PLUGIN_DIR . 'includes/backup.php';
