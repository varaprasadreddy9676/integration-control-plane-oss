type Settings = Record<string, unknown> | null | undefined;

/**
 * The sign-in settings to save.
 *
 * A form hands over only the fields on screen, but an integration can hold settings
 * with no field (set by script or API). While the sign-in type is unchanged they are
 * kept; after a change of type only what the new type shows is saved.
 *
 * @param held everything the form holds, including values that have no field
 * @param shown what the fields on screen hold
 */
export function authConfigToSave(sameType: boolean, held: Settings, shown: Settings): Settings {
  if (!sameType) return shown ?? held;
  return held || shown ? { ...held, ...shown } : undefined;
}
