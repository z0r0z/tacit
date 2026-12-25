// /spx/: asks whether the Tide Pool is live (through the private route, as everything of the pool's is) as soon as the pool's own small modules are here, while the page's
// module is still loading. The page asks the same question of the same module and joins this one (tide.js `tideLive`), so its panel opens as soon as the page can draw it.
import { tideLive } from '/spx/tide.js?cb=6d3cb822';
tideLive().catch(() => {});
