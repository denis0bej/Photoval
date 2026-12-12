/** The ids of the gallery as last shown, so the viewer can swipe to neighbours. */
export let galleryOrder: string[] = [];
export function setGalleryOrder(ids: string[]) {
  galleryOrder = ids;
}
