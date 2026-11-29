export const FREEZE_OBJECT = "control/traffic-freeze.json";

/** The object survives D1 restores and is read by existing workflow instances. */
export async function isTrafficFrozen(env: object, bucket: R2Bucket): Promise<boolean> {
  if (Reflect.get(env, "TRAFFIC_FROZEN") === "true") return true;
  try { return (await bucket.head(FREEZE_OBJECT)) !== null; }
  catch { return true; } // An unavailable recovery control never permits new mutations or child access.
}
