import { fetchFirstUnit } from "./first-unit-worker.js";
import { firstUnitError } from "./first-unit.js";

export default {
  fetch(request, env) {
    const origin = new URL(request.url).origin;
    if (origin !== env.FIRST_UNIT_ORIGIN || !origin.startsWith("https://")) {
      return firstUnitError(404);
    }
    return fetchFirstUnit(request, env, origin);
  },
};
