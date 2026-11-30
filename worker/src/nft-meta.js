// A card's own metadata, from its tokenURI (an on-chain data: URL of JSON): -> { image, name, description, attributes } or null. Only a data: image of a kind a browser
// draws as a plain picture is kept (never an address to fetch), and the text is bounded. The dapp reads the same way (dapp/shop/cards.js parseTokenUri).
export function cardMeta(uri) {
  try {
    const s = String(uri || '');
    let json;
    if (s.startsWith('data:application/json;base64,')) json = new TextDecoder().decode(Uint8Array.from(atob(s.slice(29)), (c) => c.charCodeAt(0)));
    else if (s.startsWith('data:application/json,')) json = decodeURIComponent(s.slice(22));
    else if (s.startsWith('data:application/json;utf8,')) json = s.slice(27);
    else return null;
    const m = JSON.parse(json);
    if (typeof m.image !== 'string' || !/^data:image\/(svg\+xml|png|gif|webp)[;,]/.test(m.image) || m.image.length > 300000) return null;
    const attributes = Array.isArray(m.attributes)
      ? m.attributes.filter((a) => a && typeof a === 'object' && (typeof a.value === 'string' || typeof a.value === 'number')).slice(0, 24)
        .map((a) => ({ trait_type: String(a.trait_type ?? '').slice(0, 40), value: typeof a.value === 'number' ? a.value : String(a.value).slice(0, 80) }))
      : [];
    return { image: m.image, name: typeof m.name === 'string' ? m.name.slice(0, 80) : null, description: typeof m.description === 'string' ? m.description.slice(0, 1000) : null, attributes };
  } catch { return null; }
}
