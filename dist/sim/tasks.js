import { SimError } from "./world.js";
const RAD = Math.PI / 180;
const r3 = (v) => Math.round(v * 1000) / 1000;
const BLOCK = 0.03;
function polar(r, deg) {
    return [r3(r * Math.cos(deg * RAD)), r3(r * Math.sin(deg * RAD))];
}
function objPos(world, id) {
    return world.objectPose(id);
}
function onBench(world, id) {
    const o = world.objects.get(id);
    return objPos(world, id).pos[2] < o.size[2] / 2 + 0.006;
}
function notHeld(world, ids) {
    const h = world.held && ids.includes(world.held);
    return { name: "released", pass: !h, detail: h ? `"${world.held}" is still in the gripper` : "gripper is not holding a task object" };
}
/** Pick spots with a minimum spacing using the scene RNG. */
function spots(world, n, minSep, rRange, angRange) {
    for (let attempt = 0; attempt < 500; attempt++) {
        const out = [];
        for (let i = 0; i < n; i++)
            out.push(polar(world.rng.range(rRange[0], rRange[1]), world.rng.range(angRange[0], angRange[1])));
        let ok = true;
        for (let i = 0; i < n && ok; i++)
            for (let j = i + 1; j < n && ok; j++)
                if (Math.hypot(out[i][0] - out[j][0], out[i][1] - out[j][1]) < minSep)
                    ok = false;
        if (ok)
            return out;
    }
    throw new SimError("layout_failed", "could not lay out the task; try another seed");
}
const PALETTE = ["red", "blue", "yellow", "green", "orange", "purple"];
export const TASKS = [
    {
        id: "pick_place",
        title: "Pick and place",
        summary: "Move one block into a scribed target zone on the plate.",
        async setup(world) {
            const color = world.rng.pick(PALETTE);
            const [b, z] = spots(world, 2, 0.11, [0.13, 0.23], [-55, 55]);
            const zoneYaw = Math.atan2(z[1], z[0]);
            world.addFixture({ id: "zone_A", kind: "zone", pos: z, size: [0.07, 0.07, 0], yaw: zoneYaw, color: "#2d5fa8", label: "zone A" });
            const blk = world.spawnObject({ shape: "box", color, x: b[0], y: b[1], yaw_deg: world.rng.range(-35, 35), id: `${color}_1` });
            await world.settle();
            return `Pick up block "${blk.id}" and put it down inside target zone "zone_A" (a 70 mm square painted on the plate). Leave it on the plate and open the gripper.`;
        },
        check(world) {
            const id = [...world.objects.keys()][0];
            const zone = world.fixtures.get("zone_A");
            const p = objPos(world, id).pos;
            const inside = world.insideFixture(p, zone);
            const d = Math.hypot(p[0] - zone.pos[0], p[1] - zone.pos[1]);
            const crit = [
                { name: "in_zone", pass: inside, detail: `block centre is ${r3(d)} m from the zone centre` },
                { name: "on_plate", pass: onBench(world, id), detail: `block centre z=${r3(p[2])}` },
                notHeld(world, [id]),
            ];
            const success = crit.every((c) => c.pass);
            return { success, score: success ? 1 : Math.max(0, 0.5 * (1 - d / 0.25)), criteria: crit };
        },
    },
    {
        id: "stack",
        title: "Stack two blocks",
        summary: "Put one block squarely on top of another.",
        async setup(world) {
            const [c1, c2] = world.rng.shuffle(PALETTE.slice()).slice(0, 2);
            const [a, b] = spots(world, 2, 0.09, [0.13, 0.23], [-55, 55]);
            const top = world.spawnObject({ shape: "box", color: c1, x: a[0], y: a[1], yaw_deg: world.rng.range(-30, 30), id: `${c1}_1` });
            const base = world.spawnObject({ shape: "box", color: c2, x: b[0], y: b[1], yaw_deg: world.rng.range(-30, 30), id: `${c2}_1` });
            await world.settle();
            return `Stack block "${top.id}" on top of block "${base.id}". Both are ${BLOCK * 1000} mm cubes. The top block must rest on the base block (centres within 9 mm horizontally) with the gripper open.`;
        },
        check(world) {
            const [topId, baseId] = [...world.objects.keys()];
            const top = objPos(world, topId), base = objPos(world, baseId);
            const off = Math.hypot(top.pos[0] - base.pos[0], top.pos[1] - base.pos[1]);
            const dz = top.pos[2] - base.pos[2];
            const want = (world.objects.get(topId).size[2] + world.objects.get(baseId).size[2]) / 2;
            const crit = [
                { name: "aligned", pass: off < 0.009, detail: `horizontal offset ${r3(off * 1000)} mm (limit 9 mm)` },
                { name: "resting_on_base", pass: Math.abs(dz - want) < 0.004, detail: `height above base ${r3(dz * 1000)} mm (expected ${r3(want * 1000)} mm)` },
                { name: "base_on_plate", pass: onBench(world, baseId), detail: `base block z=${r3(base.pos[2])}` },
                { name: "upright", pass: top.tilt < 12 * RAD, detail: `top block tilt ${r3(top.tilt / RAD)} deg` },
                notHeld(world, [topId, baseId]),
            ];
            const success = crit.every((c) => c.pass);
            const partial = 0.5 * Math.max(0, 1 - off / 0.2) * (dz > want - 0.004 ? 1 : 0.5);
            return { success, score: success ? 1 : r3(partial), criteria: crit };
        },
    },
    {
        id: "sort_by_colour",
        title: "Sort blocks by colour",
        summary: "Drop red blocks into the red bin and blue blocks into the blue bin.",
        async setup(world) {
            const flip = world.rng.next() < 0.5;
            const binAng = flip ? [-50, 50] : [50, -50];
            world.addFixture({ id: "bin_red", kind: "bin", pos: polar(0.19, binAng[0]), size: [0.08, 0.08, 0.02], yaw: binAng[0] * RAD, color: "red", label: "red bin" });
            world.addFixture({ id: "bin_blue", kind: "bin", pos: polar(0.19, binAng[1]), size: [0.08, 0.08, 0.02], yaw: binAng[1] * RAD, color: "blue", label: "blue bin" });
            // four slots (two radii x two azimuths) with a little jitter, colours shuffled
            const slots = [[0.13, -18], [0.13, 18], [0.205, -16], [0.205, 16]];
            const colors = world.rng.shuffle(["red", "red", "blue", "blue"]);
            slots.forEach(([r, a], i) => {
                const p = polar(r + world.rng.range(-0.006, 0.006), a + world.rng.range(-2.5, 2.5));
                world.spawnObject({ shape: "box", color: colors[i], x: p[0], y: p[1], yaw_deg: world.rng.range(-25, 25) });
            });
            await world.settle();
            return 'Put every red block into "bin_red" and every blue block into "bin_blue" (80 mm trays with 20 mm walls). Blocks: ' + [...world.objects.keys()].join(", ") + ". Lift blocks above the tray walls before moving over a tray.";
        },
        check(world) {
            const crit = [];
            let good = 0;
            for (const o of world.objects.values()) {
                const bin = world.fixtures.get(`bin_${o.color}`);
                const p = objPos(world, o.id).pos;
                const inside = world.insideFixture(p, bin, 0.005) && p[2] < 0.05;
                if (inside)
                    good++;
                const where = [...world.fixtures.values()].find((f) => world.insideFixture(p, f));
                crit.push({ name: `${o.id}_sorted`, pass: inside, detail: inside ? `in ${bin.id}` : where ? `in ${where.id} (wrong bin)` : `on the plate at (${r3(p[0])}, ${r3(p[1])})` });
            }
            crit.push(notHeld(world, [...world.objects.keys()]));
            const success = crit.every((c) => c.pass);
            return { success, score: r3(good / world.objects.size), criteria: crit };
        },
    },
    {
        id: "wall_transfer",
        title: "Transfer over a wall",
        summary: "Carry a block over a low wall into a zone without touching the wall.",
        async setup(world) {
            const side = world.rng.next() < 0.5 ? 1 : -1;
            const color = world.rng.pick(PALETTE);
            const r = world.rng.range(0.17, 0.21);
            world.addFixture({ id: "wall_1", kind: "wall", pos: polar(r, 0), size: [0.1, 0.012, 0.035], yaw: 0, color: "brass", label: "wall" });
            world.addFixture({ id: "zone_B", kind: "zone", pos: polar(r, -side * 30), size: [0.07, 0.07, 0], yaw: -side * 30 * RAD, color: "#2d5fa8", label: "zone B" });
            const p = polar(world.rng.range(0.16, 0.22), side * world.rng.range(25, 40));
            const blk = world.spawnObject({ shape: "box", color, x: p[0], y: p[1], yaw_deg: world.rng.range(-20, 20), id: `${color}_1` });
            await world.settle();
            return `Move block "${blk.id}" into "zone_B" on the far side of "wall_1" (35 mm tall). Neither the arm nor the block may touch the wall: carry the block high enough (the block bottom must clear 35 mm).`;
        },
        check(world) {
            const id = [...world.objects.keys()][0];
            const zone = world.fixtures.get("zone_B");
            const p = objPos(world, id).pos;
            const inside = world.insideFixture(p, zone);
            const touches = world.metrics.collisions;
            const crit = [
                { name: "in_zone", pass: inside, detail: `block centre ${r3(Math.hypot(p[0] - zone.pos[0], p[1] - zone.pos[1]))} m from zone centre` },
                { name: "no_collisions", pass: touches === 0, detail: `${touches} collision(s) recorded` },
                { name: "on_plate", pass: onBench(world, id), detail: `block centre z=${r3(p[2])}` },
                notHeld(world, [id]),
            ];
            const success = crit.every((c) => c.pass);
            return { success, score: success ? 1 : inside ? Math.max(0, 1 - 0.25 * touches) * 0.8 : 0, criteria: crit };
        },
    },
];
export class TaskRunner {
    current = null;
    list() {
        return TASKS.map((t) => ({ id: t.id, title: t.title, summary: t.summary }));
    }
    async start(world, id, seed, callCount) {
        const def = TASKS.find((t) => t.id === id);
        if (!def)
            throw new SimError("unknown_task", `unknown task "${id}"; available: ${TASKS.map((t) => t.id).join(", ")}`);
        world.reset(seed);
        const instruction = await def.setup(world);
        this.current = { id, title: def.title, seed, instruction, startTime: world.data.time, startCalls: callCount };
        return this.current;
    }
    check(world, callCount) {
        if (!this.current)
            throw new SimError("no_task", "no task is running; call start_task first (list_tasks shows the options)");
        const def = TASKS.find((t) => t.id === this.current.id);
        const res = def.check(world, {});
        return {
            task: this.current.id,
            seed: this.current.seed,
            ...res,
            metrics: {
                sim_time_s: r3(world.data.time - this.current.startTime),
                tool_calls: callCount - this.current.startCalls,
                collisions: world.metrics.collisions,
                drops: world.metrics.drops,
            },
        };
    }
    clear() {
        this.current = null;
    }
}
