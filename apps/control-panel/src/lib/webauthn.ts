import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { WebAuthnResponseDTO } from "@spectado/shared-types";

// The only file that talks to the browser's passkey dialogs (@simplewebauthn/browser), so the rest can be tested
// without one.

export function webAuthnSupported(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** Asks the browser to sign a login challenge. Throws what the browser throws (a cancel is NotAllowedError). */
export async function signChallenge(optionsJSON: PublicKeyCredentialRequestOptionsJSON): Promise<WebAuthnResponseDTO> {
  return (await startAuthentication({ optionsJSON })) as unknown as WebAuthnResponseDTO;
}

/** Asks the browser to create a passkey. */
export async function createCredential(optionsJSON: PublicKeyCredentialCreationOptionsJSON): Promise<WebAuthnResponseDTO> {
  return (await startRegistration({ optionsJSON })) as unknown as WebAuthnResponseDTO;
}

export type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON };
