<?php
/**
 * OWPD Companion - Remote Core, Plugin, Theme & Translation Updater Module
 * Plugin Name: OWPD Companion
 * Plugin URI:  https://owpd.olpo.de
 * Description: Lightweight modular REST API companion for Olpo's WordPressDock (OWPD) browser extension.
 * Version: 1.1.0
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
	register_rest_route( 'owpd/v1', '/updates/run', array(
		'methods'             => 'POST',
		'callback'            => 'owpd_rest_run_update',
		'permission_callback' => 'owpd_updater_permission_callback',
	) );
} );

/**
 * Berechtigungsprüfung für Remote Updates (Multisite: Super-Admin erforderlich).
 */
function owpd_updater_permission_callback( ?WP_REST_Request $request = null ) {
	if ( function_exists( 'owpd_check_super_admin_permission' ) ) {
		return owpd_check_super_admin_permission( $request );
	}
	return owpd_check_admin_permission( $request );
}

/**
 * Lädt die benötigten WordPress-Upgrader-Klassen und definiert den stillen Skin.
 */
function owpd_updater_load_dependencies() {
	require_once ABSPATH . 'wp-admin/includes/admin.php';
	require_once ABSPATH . 'wp-admin/includes/file.php';
	require_once ABSPATH . 'wp-admin/includes/plugin.php';
	require_once ABSPATH . 'wp-admin/includes/theme.php';
	require_once ABSPATH . 'wp-admin/includes/misc.php';
	require_once ABSPATH . 'wp-admin/includes/update.php';
	require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';

	if ( ! class_exists( 'OWPD_Silent_Upgrader_Skin' ) ) {
		class OWPD_Silent_Upgrader_Skin extends WP_Upgrader_Skin {
			public $messages = array();
			public $errors   = array();

			public function header() {}
			public function footer() {}

			public function feedback( $feedback, ...$args ) {
				if ( is_wp_error( $feedback ) ) {
					$this->errors[] = $feedback->get_error_message();
					return;
				}
				if ( is_string( $feedback ) && '' !== $feedback ) {
					if ( ! empty( $args ) ) {
						$feedback = vsprintf( $feedback, $args );
					}
					$this->messages[] = wp_strip_all_tags( $feedback );
				}
			}

			public function error( $errors ) {
				if ( is_wp_error( $errors ) ) {
					foreach ( $errors->get_error_messages() as $msg ) {
						$this->errors[] = wp_strip_all_tags( $msg );
					}
				} elseif ( is_string( $errors ) && '' !== $errors ) {
					$this->errors[] = wp_strip_all_tags( $errors );
				}
			}
		}
	}
}

/**
 * Führt genau ein Update (core | plugin | theme | translations) aus.
 */
function owpd_rest_run_update( WP_REST_Request $request ) {
	if ( function_exists( 'wp_is_file_mod_allowed' ) && ! wp_is_file_mod_allowed( 'owpd_remote_update' ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'code'    => 'file_mod_disallowed',
			'message' => 'File modifications are disabled on this WordPress site (DISALLOW_FILE_MODS).',
		), 403 );
	}

	$params = $request->get_json_params();
	if ( ! is_array( $params ) ) {
		$params = $request->get_params();
	}

	$type   = isset( $params['type'] ) ? sanitize_key( (string) $params['type'] ) : '';
	$target = isset( $params['target'] ) ? sanitize_text_field( (string) $params['target'] ) : '';

	if ( ! in_array( $type, array( 'core', 'plugin', 'theme', 'translations' ), true ) ) {
		return new WP_REST_Response( array(
			'ok'      => false,
			'code'    => 'invalid_type',
			'message' => 'Invalid update type. Allowed: core, plugin, theme, translations.',
		), 400 );
	}

	if ( function_exists( 'set_time_limit' ) ) {
		@set_time_limit( 300 );
	}

	owpd_updater_load_dependencies();

	// Output-Buffering als zusätzlicher Schutz, falls ein Drittanbieter-Hook etwas ausgibt
	ob_start();

	try {
		if ( 'plugin' === $type ) {
			if ( '' === $target || false !== strpos( $target, '..' ) ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'invalid_target',
					'message' => 'Invalid plugin target.',
				), 400 );
			}

			$all_plugins = get_plugins();
			if ( ! isset( $all_plugins[ $target ] ) ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'plugin_not_found',
					'message' => 'Plugin not found: ' . $target,
				), 404 );
			}

			$was_active         = is_plugin_active( $target );
			$was_network_active = is_multisite() && is_plugin_active_for_network( $target );

			// Sicherstellen, dass update_plugins vor dem Upgrade befüllt ist
			$current_trans = get_site_transient( 'update_plugins' );
			if ( ! is_object( $current_trans ) || empty( $current_trans->response ) ) {
				wp_update_plugins();
			}

			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Plugin_Upgrader( $skin );
			$result   = $upgrader->upgrade( $target );

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'Plugin update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			// Zuvor aktive Plugins wieder aktivieren (Plugin_Upgrader deaktiviert während des Austauschs)
			if ( ( $was_active || $was_network_active ) && ! is_plugin_active( $target ) ) {
				activate_plugin( $target, '', $was_network_active, true );
			}

			wp_clean_plugins_cache( true );
			delete_site_transient( 'update_plugins' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			$updated_plugins = get_plugins();
			$new_version     = $updated_plugins[ $target ]['Version'] ?? '';

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'plugin',
				'target'      => $target,
				'new_version' => $new_version,
				'messages'    => $skin->messages,
			), 200 );
		}

		if ( 'theme' === $type ) {
			if ( '' === $target || false !== strpos( $target, '..' ) || false !== strpos( $target, '/' ) ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'invalid_target',
					'message' => 'Invalid theme slug.',
				), 400 );
			}

			$theme_obj = wp_get_theme( $target );
			if ( ! $theme_obj->exists() ) {
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'theme_not_found',
					'message' => 'Theme not found: ' . $target,
				), 404 );
			}

			$current_trans = get_site_transient( 'update_themes' );
			if ( ! is_object( $current_trans ) || empty( $current_trans->response ) ) {
				wp_update_themes();
			}

			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Theme_Upgrader( $skin );
			$result   = $upgrader->upgrade( $target );

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'Theme update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			wp_clean_themes_cache( true );
			delete_site_transient( 'update_themes' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			$refreshed_theme = wp_get_theme( $target );
			$new_version     = $refreshed_theme->exists() ? (string) $refreshed_theme->get( 'Version' ) : '';

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'theme',
				'target'      => $target,
				'new_version' => $new_version,
				'messages'    => $skin->messages,
			), 200 );
		}

		if ( 'core' === $type ) {
			wp_version_check( array(), true );
			$core_updates = get_site_transient( 'update_core' );
			$chosen_offer = null;

			if ( ! empty( $core_updates->updates ) && is_array( $core_updates->updates ) ) {
				foreach ( $core_updates->updates as $offer ) {
					if ( isset( $offer->response ) && 'upgrade' === $offer->response ) {
						$chosen_offer = $offer;
						break;
					}
				}
			}

			if ( ! $chosen_offer ) {
				delete_site_transient( 'update_core' );
				if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
					owpd_invalidate_status_cache();
				}
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'          => true,
					'type'        => 'core',
					'target'      => 'core',
					'new_version' => get_bloginfo( 'version' ),
					'messages'    => array( 'WordPress Core is already up to date.' ),
				), 200 );
			}

			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Core_Upgrader( $skin );
			$result   = $upgrader->upgrade( $chosen_offer );

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'WordPress Core update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			delete_site_transient( 'update_core' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'core',
				'target'      => 'core',
				'new_version' => is_string( $result ) ? $result : ( $chosen_offer->current ?? '' ),
				'messages'    => $skin->messages,
			), 200 );
		}

		if ( 'translations' === $type ) {
			$skin     = new OWPD_Silent_Upgrader_Skin();
			$upgrader = new Language_Pack_Upgrader( $skin );
			$result   = $upgrader->bulk_upgrade();

			if ( is_wp_error( $result ) || false === $result || ! empty( $skin->errors ) ) {
				$err_msg = is_wp_error( $result )
					? $result->get_error_message()
					: ( ! empty( $skin->errors ) ? implode( ' | ', $skin->errors ) : 'Translation update failed.' );
				ob_end_clean();
				return new WP_REST_Response( array(
					'ok'      => false,
					'code'    => 'upgrade_failed',
					'message' => $err_msg,
				), 500 );
			}

			delete_site_transient( 'update_plugins' );
			delete_site_transient( 'update_themes' );
			delete_site_transient( 'update_core' );
			if ( function_exists( 'owpd_invalidate_status_cache' ) ) {
				owpd_invalidate_status_cache();
			}

			ob_end_clean();
			return new WP_REST_Response( array(
				'ok'          => true,
				'type'        => 'translations',
				'target'      => 'translations',
				'new_version' => '',
				'messages'    => $skin->messages,
			), 200 );
		}
	} catch ( Throwable $e ) {
		if ( ob_get_level() > 0 ) {
			ob_end_clean();
		}
		return new WP_REST_Response( array(
			'ok'      => false,
			'code'    => 'updater_exception',
			'message' => $e->getMessage(),
		), 500 );
	}

	if ( ob_get_level() > 0 ) {
		ob_end_clean();
	}
	return new WP_REST_Response( array( 'ok' => false, 'message' => 'Unhandled update request.' ), 400 );
}
