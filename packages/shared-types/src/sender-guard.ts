export const TRUSTED_EXTENSION_PATHS = new Set<string>(['/options.html', '/popup.html']);

const ALLOWED_RUNTIME_PROTOCOLS = new Set<string>(['http:', 'https:', 'chrome-extension:']);

export interface RuntimeSenderLike {
  id?: string;
  url?: string;
  origin?: string;
  frameId?: number;
  tab?: {
    id?: number;
    url?: string;
  };
}

/**
 * Strictly validates that a runtime message came from a top-level trusted extension page
 * (options.html or popup.html) hosted at the exact chrome-extension://<extensionId> origin.
 * Never relies on URL prefix matching or the presence/absence of sender.tab alone.
 */
export function validateTrustedExtensionSender(
  sender: RuntimeSenderLike | undefined,
  extensionId: string,
): { trusted: boolean; reason?: string } {
  if (!extensionId || !sender || sender.id !== extensionId) {
    return { trusted: false, reason: 'Mismatched or missing sender extension ID.' };
  }
  if (typeof sender.url !== 'string' || sender.url.length === 0) {
    return { trusted: false, reason: 'Missing sender URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(sender.url);
  } catch {
    return { trusted: false, reason: 'Malformed sender URL.' };
  }

  const expectedOrigin = `chrome-extension://${extensionId}`;
  // Note: Node.js WHATWG URL treats chrome-extension: as a non-special scheme (origin === 'null'),
  // whereas Chromium reports origin === 'chrome-extension://<id>'. Validate all authority components
  // explicitly and reject any unexpected origin string.
  if (
    parsed.protocol !== 'chrome-extension:' ||
    parsed.hostname !== extensionId ||
    parsed.host !== extensionId ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    (parsed.origin !== expectedOrigin && parsed.origin !== 'null')
  ) {
    return { trusted: false, reason: 'Sender URL origin does not match extension origin.' };
  }

  if (sender.origin !== undefined && sender.origin !== expectedOrigin) {
    return { trusted: false, reason: 'Sender origin does not match extension origin.' };
  }

  if (!TRUSTED_EXTENSION_PATHS.has(parsed.pathname)) {
    return { trusted: false, reason: `Sender path "${parsed.pathname}" is not allowlisted.` };
  }

  if (sender.frameId !== undefined && sender.frameId !== 0) {
    return { trusted: false, reason: 'Subframes are not permitted for privileged operations.' };
  }

  return { trusted: true };
}

/**
 * Validates that a non-privileged runtime message comes from this extension's ID
 * and, when a sender URL is present, uses an allowed protocol (http:, https:, chrome-extension:).
 */
export function validateExtensionRuntimeSender(
  sender: RuntimeSenderLike | undefined,
  extensionId: string,
): { valid: boolean; reason?: string } {
  if (!extensionId || !sender || sender.id !== extensionId) {
    return { valid: false, reason: 'Unauthorized sender extension ID.' };
  }
  if (sender.url !== undefined) {
    if (typeof sender.url !== 'string' || sender.url.length === 0) {
      return { valid: false, reason: 'Malformed sender URL.' };
    }
    let parsed: URL;
    try {
      parsed = new URL(sender.url);
    } catch {
      return { valid: false, reason: 'Malformed sender URL.' };
    }
    if (!ALLOWED_RUNTIME_PROTOCOLS.has(parsed.protocol)) {
      return { valid: false, reason: `Disallowed sender protocol "${parsed.protocol}".` };
    }
  }
  return { valid: true };
}
