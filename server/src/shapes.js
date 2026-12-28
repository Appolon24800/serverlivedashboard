/* Holds the shape of the current print, gzipped. A new one replaces it. */
export function createShapes() {
  let held = null;
  return {
    put(id, gzipped) {
      held = { id, gzipped };
      return `/api/printer/shape/${id}`;
    },
    get: (id) => (held?.id === id ? held.gzipped : null),
  };
}
