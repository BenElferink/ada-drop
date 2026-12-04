import type { AirdropSettings, BlacklistSettings } from '@/@types'

/**
 * The settings the snapshot runs with: the choices so far plus the blacklist step's `getData()`.
 * The same merge the modal's Next made when Blacklist and Run Snapshot were two steps (#108).
 */
export const snapshotSettings = (settings: AirdropSettings, blacklist: BlacklistSettings): AirdropSettings => ({ ...settings, ...blacklist })
