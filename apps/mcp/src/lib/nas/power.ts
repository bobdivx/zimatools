import { listDisks, powerState, type BlockDisk } from "./disks.js";
import { mapLimit } from "./exec.js";

export { listDisks };

export function mapLimitPower(disks: BlockDisk[]) {
  return mapLimit(disks, 4, async (d) => {
    const p = await powerState(d);
    return { device: d.path, kind: d.kind, model: d.model, power: p.state, error: p.error };
  });
}
