<?php
/**
 * Plugin Name: OWPD Companion
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 0.6.3-beta
 * Author: Ole Poetter
 * Author URI: https://olpo.de
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'OWPD_VERSION', '0.6.3-beta' );
define( 'OWPD_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );

// Module laden (filemanager früh laden, damit der Shutdown-Rollback-Handler aktiv ist)
require_once OWPD_PLUGIN_DIR . 'includes/auth.php';
require_once OWPD_PLUGIN_DIR . 'includes/filemanager.php';
require_once OWPD_PLUGIN_DIR . 'includes/status.php';
require_once OWPD_PLUGIN_DIR . 'includes/login.php';
require_once OWPD_PLUGIN_DIR . 'includes/backup.php';
