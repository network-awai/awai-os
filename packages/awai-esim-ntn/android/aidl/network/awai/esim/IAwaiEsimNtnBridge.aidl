/*
 * Awai OS System eSIM / NTN Bridge AIDL Contract (AWAI-3898).
 *
 * Bridges Awai OS system clients (signature-protected permission
 * network.awai.permission.ESIM_NTN_CONTROL) to AOSP EuiccManager / System LPA
 * (GSMA SGP.22), CarrierConfigManager NTN overlays, and SatelliteManager /
 * ISatellite Dual-HAL.
 *
 * Standing Invariants:
 * - Fail-closed hardware guard: devices without eUICC/NTN (e.g. moto g05) MUST
 *   return HARDWARE_EUICC_UNSUPPORTED / HARDWARE_NTN_UNSUPPORTED.
 * - Green-Cross (ADR-2608130100): egressPermitted defaults to false.
 * - Credential Cards (ADR-0093): callers pass matchingIdSha256 or sealed
 *   keystore handles; raw activation secrets are never logged.
 */
package network.awai.esim;

interface IAwaiEsimNtnBridge {
    /** Returns true ONLY if built-in or removable eUICC hardware is present. */
    boolean isEuiccHardwareSupported();

    /** Returns true ONLY if 3GPP Rel-17 NTN modem/HAL capability is present. */
    boolean isRel17NtnSupported();

    /**
     * Requests SGP.22 profile download via reviewed SM-DP+ host and verified
     * owner consent digest. Returns JSON-encoded AuditReceipt (never raw secrets).
     */
    String downloadProfileWithConsent(
        in String smdpHost,
        in String matchingIdSha256,
        in String carrierName,
        in String plmn,
        in String ownerConsentDigestSha256,
        in boolean allowLocalVirtualDemo
    );

    /** Enables or disables a profile on the requested MEP port (0 or 1). */
    String setProfileEnabledWithConsent(
        in String profileId,
        in int portIndex,
        in boolean enabled,
        in String ownerConsentDigestSha256
    );

    /** Deletes a DISABLED eSIM profile after owner consent verification. */
    String deleteProfileWithConsent(
        in String profileId,
        in String ownerConsentDigestSha256
    );

    /** Queries SatelliteManager / ISatellite state and NtnSignalStrength (0..4). */
    String querySatelliteAvailability();

    /**
     * Enables or disables SatelliteManager / ISatellite radio. Live activation
     * fails closed when egressPermitted is false; Cuttlefish demo mode permits
     * local loopback with 0 external bytes.
     */
    String setSatelliteEnabledWithConsent(
        in boolean enabled,
        in boolean demoMode,
        in String ownerConsentDigestSha256
    );

    /**
     * Sends a bounded (<= 300 byte) Rel-17 NTN datagram with owner consent.
     * External operator registration is permanently blocked fail-closed.
     */
    String sendSatelliteDatagramWithConsent(
        in String datagramType,
        in byte[] payload,
        in boolean isEmergency,
        in boolean demoMode,
        in String ownerConsentDigestSha256
    );
}
