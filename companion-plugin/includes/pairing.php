<?php
/**
 * OWPD Companion - 1-Click Pairing Code Generator
 * License:     GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: owpd-companion
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'admin_menu', function () {
	add_options_page(
		'OWPD Companion',
		'OWPD Companion',
		'manage_options',
		'owpd-companion',
		'owpd_render_pairing_page'
	);
} );

// Direkter "Mit OWPD verbinden"-Link in der Plugin-Liste
add_filter( 'plugin_action_links_' . plugin_basename( OWPD_PLUGIN_DIR . 'owpd-companion.php' ), function ( $links ) {
	$url = admin_url( 'options-general.php?page=owpd-companion' );
	array_unshift(
		$links,
		'<a href="' . esc_url( $url ) . '"><strong>' . esc_html__( 'Mit OWPD verbinden', 'owpd-companion' ) . '</strong></a>'
	);
	return $links;
} );

function owpd_render_pairing_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}

	$pairing_code = '';
	$error_msg    = '';

	if ( isset( $_POST['owpd_generate_pairing'] ) && check_admin_referer( 'owpd_pairing_action', 'owpd_pairing_nonce' ) ) {
		if ( ! class_exists( 'WP_Application_Passwords' ) ) {
			$error_msg = __( 'Application Passwords werden von dieser WordPress-Installation nicht unterstützt (HTTPS erforderlich oder deaktiviert).', 'owpd-companion' );
		} else {
			$user = wp_get_current_user();
			$name = 'OWPD Extension (' . gmdate( 'Y-m-d H:i' ) . ')';

			$created = WP_Application_Passwords::create_new_application_password(
				$user->ID,
				array( 'name' => $name )
			);

			if ( is_wp_error( $created ) ) {
				$error_msg = $created->get_error_message();
			} else {
				$plain_password = $created[0];
				$payload        = array(
					'v'           => 1,
					'name'        => get_bloginfo( 'name' ) ?: parse_url( home_url(), PHP_URL_HOST ),
					'url'         => untrailingslashit( home_url() ),
					'username'    => $user->user_login,
					'appPassword' => $plain_password,
				);

				$pairing_code = 'OWPD1:' . base64_encode( wp_json_encode( $payload ) );
			}
		}
	}
	?>
	<div class="wrap" style="max-width: 680px;">
		<h1>OWPD Companion – 1-Click Pairing</h1>
		<p>Verbinde diese WordPress-Installation mit einem Klick in deiner OWPD Browser-Extension, ohne ein Application Password manuell anzulegen oder abzutippen.</p>

		<?php if ( $error_msg ) : ?>
			<div class="notice notice-error"><p><?php echo esc_html( $error_msg ); ?></p></div>
		<?php endif; ?>

		<?php if ( $pairing_code ) : ?>
			<div class="notice notice-success" style="padding: 12px 16px;">
				<p><strong>Pairing-Code wurde erstellt!</strong> Kopiere diesen Code und füge ihn in OWPD im Formular unter <em>„Quick-Pairing“</em> ein. (Der Code wird aus Sicherheitsgründen nur einmal angezeigt.)</p>
				<div style="display: flex; gap: 8px; margin-top: 8px;">
					<input
						type="text"
						id="owpd-pairing-code"
						class="large-text code"
						readonly
						value="<?php echo esc_attr( $pairing_code ); ?>"
						onclick="this.select();"
					/>
					<button
						type="button"
						class="button button-primary"
						onclick="navigator.clipboard.writeText(document.getElementById('owpd-pairing-code').value).then(() => { this.textContent = 'Kopiert ✓'; });"
					>
						Kopieren
					</button>
				</div>
			</div>
		<?php endif; ?>

		<form method="post" style="margin-top: 16px;">
			<?php wp_nonce_field( 'owpd_pairing_action', 'owpd_pairing_nonce' ); ?>
			<button type="submit" name="owpd_generate_pairing" class="button button-primary button-hero">
				Pairing-Code generieren
			</button>
		</form>
	</div>
	<?php
}
