type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function disableAdInsertionNode(target: JsonRecord): boolean {
  let modified = false;
  if (isRecord(target.addons) && isRecord(target.addons.adInsertion)) {
    const adInsertion = target.addons.adInsertion;
    if (adInsertion.enabled !== false) {
      adInsertion.enabled = false;
      modified = true;
    }
    if (adInsertion.forceDisableAdInsertion !== true) {
      adInsertion.forceDisableAdInsertion = true;
      modified = true;
    }
  }
  if (target.requestSlePreroll === true) {
    target.requestSlePreroll = false;
    modified = true;
  }
  return modified;
}

export function rewritePeacockBrowserConfig(text: string): { text: string; modified: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { text, modified: false };
  }
  if (!isRecord(parsed)) return { text, modified: false };

  let modified = false;
  for (const key of ['default', 'VOD', 'Live', 'SingleLiveEvent', 'Clip', 'FER', 'Advert']) {
    const section = parsed[key];
    if (isRecord(section) && disableAdInsertionNode(section)) {
      modified = true;
    }
  }

  if (Array.isArray(parsed.deviceMatchers)) {
    for (const matcher of parsed.deviceMatchers) {
      if (!isRecord(matcher) || !isRecord(matcher.config)) continue;
      for (const value of Object.values(matcher.config)) {
        if (isRecord(value) && disableAdInsertionNode(value)) {
          modified = true;
        }
      }
    }
  }

  return modified ? { text: JSON.stringify(parsed), modified: true } : { text, modified: false };
}

export function rewritePeacockPlayout(
  text: string,
  options: { blockAds: boolean },
): { text: string; blocked: boolean } {
  if (!options.blockAds) return { text, blocked: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { text, blocked: false };
  }
  if (!isRecord(parsed)) return { text, blocked: false };

  const adInstructions = isRecord(parsed.adInstructions) ? parsed.adInstructions : undefined;
  const thirdParties = isRecord(parsed.thirdParties) ? parsed.thirdParties : undefined;
  const hasFreewheel = Boolean(thirdParties && isRecord(thirdParties.FREEWHEEL));

  const prerollEnabled = adInstructions?.dai_PreRollEnabled === 'true';
  // CVSDK playoutResponseAdapter defaults vamMidrollEnabled to true unless explicitly "false".
  const midrollEnabled =
    adInstructions !== undefined ? adInstructions.dai_MidRollEnabled !== 'false' : hasFreewheel;

  if (!prerollEnabled && !midrollEnabled && !hasFreewheel) {
    return { text, blocked: false };
  }

  // Disable DAI pre-roll & mid-roll flags so CVSDK keeps the clean origin CDN stream directly.
  parsed.adInstructions = {
    ...(adInstructions ?? {}),
    dai_MidRollEnabled: 'false',
    dai_PreRollEnabled: 'false',
  };

  return { text: JSON.stringify(parsed), blocked: true };
}
