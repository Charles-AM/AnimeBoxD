import type { AppData } from "../types/anime";

// Existing account entries take precedence on conflicts.
export function mergeGuestData(existing: AppData, guest: AppData): AppData {
  function union<T>(first: T[], second: T[], key: (item: T) => string | number): T[] {
    const seen = new Set(first.map(key));
    return [...first, ...second.filter((item) => {
      const id = key(item);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })];
  }
  const settings = { ...existing.settings };
  settings.favoriteAnimeIds = union(settings.favoriteAnimeIds, guest.settings.favoriteAnimeIds, (id) => id);
  settings.favoriteMangaIds = union(settings.favoriteMangaIds, guest.settings.favoriteMangaIds, (id) => id);
  settings.favoriteAnimeCatalog = union(settings.favoriteAnimeCatalog, guest.settings.favoriteAnimeCatalog, (item) => item.mal_id);
  settings.favoriteMangaCatalog = union(settings.favoriteMangaCatalog, guest.settings.favoriteMangaCatalog, (item) => (item.mediaType || "manga") + ":" + item.mal_id);
  const lists = union(existing.lists, guest.lists, (item) => item.id).map((list) => {
    const other = guest.lists.find((item) => item.id === list.id);
    return other ? { ...list, animeIds: union(list.animeIds, other.animeIds, (id) => id) } : list;
  });
  return {
    ...existing, settings, lists,
    library: union(existing.library, guest.library, (item) => item.mal_id),
    mangaLibrary: union(existing.mangaLibrary, guest.mangaLibrary, (item) => (item.mediaType || "manga") + ":" + item.mal_id),
    reviews: union(existing.reviews, guest.reviews, (item) => item.id),
    diary: union(existing.diary, guest.diary, (item) => item.id)
  };
}
