// A shared roster for saved agents, new chats and unnamed native sessions.
// Hash the native ID so an observed session keeps its name across refreshes.
const names = [
    "Vega", "Bruno", "Alma", "Nico", "Duna", "Otto", "Noa", "Kai",
    "Mina", "Leo", "Ada", "Milo", "Nora", "Axel", "Lola", "Río",
    "Mara", "Teo", "Olivia", "Hugo", "Iris", "Alan", "Uma", "Max",
    "Alba", "Ciro", "Lía", "Eric", "Vera", "Simón", "Zoe", "Lucas",
    "Kira", "Darío", "Maya", "Álex", "Inés", "Arlo", "Lua", "Elio",
    "Ona", "Gael", "Tina", "Enzo", "Cora", "Julio", "Ingrid", "Félix"
];
export function defaultAgentName(seed, taken = []) {
    let index = 0;
    for (let i = 0; i < seed.length; i++)
        index = (Math.imul(index, 31) + seed.charCodeAt(i)) >>> 0;
    const used = new Set(Array.from(taken, name => name.trim().normalize("NFKC").toLowerCase()));
    for (let i = 0;; i++) {
        const base = names[(index + i) % names.length];
        const candidate = i < names.length ? base : base + " " + (1 + Math.floor(i / names.length));
        if (!used.has(candidate.toLowerCase()))
            return candidate;
    }
}
