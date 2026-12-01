const form = document.querySelector("[data-contact-place-search]");
const categoryInput = document.querySelector("[data-contact-place-type]");
const areaInput = document.querySelector("[data-contact-place-area]");
const statusElement = document.querySelector("[data-contact-place-status]");
const resultsElement = document.querySelector("[data-contact-place-results]");
const submitButton = form?.querySelector('button[type="submit"]');

const categories = {
  all: {
    label: "NGOs and hotels",
    filters: [
      '[office~"^(ngo|charity|association)$"]',
      '[amenity~"^(food_bank|community_centre|social_facility)$"]',
      '[social_facility~"^(food_bank|shelter)$"]',
      '[tourism~"^(hotel|motel|hostel|guest_house)$"]',
    ],
  },
  community: {
    label: "NGOs and community organizations",
    filters: [
      '[office~"^(ngo|charity|association)$"]',
      '[amenity~"^(food_bank|community_centre|social_facility)$"]',
      '[social_facility~"^(food_bank|shelter)$"]',
    ],
  },
  hotel: {
    label: "hotels",
    filters: ['[tourism~"^(hotel|motel|hostel|guest_house)$"]'],
  },
};

const requestCache = new Map();
const cacheDurationMs = 30 * 60 * 1000;
const searchRadiusMeters = 5000;
let lastGeocodeRequestAt = 0;
let searchInProgress = false;

if (form && categoryInput && areaInput && statusElement && resultsElement && submitButton) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (searchInProgress) return;

    const area = areaInput.value.trim();
    const category = categories[categoryInput.value];
    if (!area || !category) return;

    searchInProgress = true;
    submitButton.disabled = true;
    submitButton.textContent = "Searching…";
    statusElement.textContent = `Searching OpenStreetMap for ${category.label.toLowerCase()}…`;
    resultsElement.replaceChildren();

    try {
      const location = await geocodeArea(area);
      if (!location) {
        statusElement.textContent = `No matching city or area found for "${area}". Try a more specific location.`;
        return;
      }

      const cacheKey = `places:${categoryInput.value}:${location.lat.toFixed(3)},${location.lon.toFixed(3)}`;
      const places = await cachedRequest(cacheKey, () => searchOpenStreetMap(category, location));
      const phonePlaces = places.filter((place) => place.phone && normalizePhone(place.phone));
      phonePlaces.forEach(addPhoneResult);

      statusElement.textContent = phonePlaces.length
        ? `Found ${phonePlaces.length} mapped place${phonePlaces.length === 1 ? "" : "s"} with a public phone number within 5 km of ${area}.`
        : `No mapped ${category.label.toLowerCase()} with a phone number found within 5 km of ${area}. Try another area.`;
    } catch (error) {
      console.error("OpenStreetMap contact search failed:", error);
      statusElement.textContent = "Place search is temporarily unavailable. Please try again in a moment.";
    } finally {
      searchInProgress = false;
      submitButton.disabled = false;
      submitButton.textContent = "Find phone numbers";
    }
  });
}

async function geocodeArea(area) {
  const cacheKey = `geocode:${area.toLocaleLowerCase()}`;
  return cachedRequest(cacheKey, async () => {
    const waitMs = Math.max(0, 1000 - (Date.now() - lastGeocodeRequestAt));
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    lastGeocodeRequestAt = Date.now();

    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.search = new URLSearchParams({ format: "jsonv2", limit: "1", q: area }).toString();
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Geocoding request failed with status ${response.status}`);
    const results = await response.json();
    if (!results.length) return null;

    const lat = Number(results[0].lat);
    const lon = Number(results[0].lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      throw new Error("Geocoding service returned invalid coordinates");
    }
    return { lat, lon };
  });
}

async function searchOpenStreetMap(category, location) {
  const selectors = category.filters.map((filter) => (
    `nwr(around:${searchRadiusMeters},${location.lat},${location.lon})[name]${filter};`
  )).join("\n");
  const query = `[out:json][timeout:20];(${selectors});out center;`;
  const response = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: new URLSearchParams({ data: query }),
  });
  if (!response.ok) throw new Error(`OpenStreetMap search failed with status ${response.status}`);
  const data = await response.json();
  return (data.elements || []).map((element) => {
    const tags = element.tags || {};
    const elementId = String(element.id || "");
    const elementType = ["node", "way", "relation"].includes(element.type) ? element.type : "";
    return {
      id: /^\d+$/.test(elementId) && elementType ? `${elementType}/${elementId}` : "",
      name: tags.name || "Unnamed place",
      phone: tags.phone || tags["contact:phone"] || tags.mobile || tags["contact:mobile"] || "",
    };
  }).filter((place) => place.id);
}

function addPhoneResult(place) {
  const card = document.createElement("article");
  card.className = "map-place-card";
  const title = document.createElement("h3");
  title.textContent = place.name;
  card.appendChild(title);

  const phoneLine = document.createElement("p");
  phoneLine.className = "map-place-phone";
  const phoneLink = document.createElement("a");
  phoneLink.href = `tel:${normalizePhone(place.phone)}`;
  phoneLink.textContent = `Call: ${place.phone}`;
  phoneLine.appendChild(phoneLink);
  card.appendChild(phoneLine);

  const listingLink = document.createElement("a");
  listingLink.href = `https://www.openstreetmap.org/${place.id}`;
  listingLink.target = "_blank";
  listingLink.rel = "noopener noreferrer";
  listingLink.textContent = "OpenStreetMap listing ↗";
  card.appendChild(listingLink);
  resultsElement.appendChild(card);
}

function normalizePhone(phone) {
  return phone.replace(/[^\d+*#,;]/g, "");
}

function cachedRequest(key, load) {
  const cached = requestCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
  return load().then((value) => {
    requestCache.set(key, { value, expiresAt: Date.now() + cacheDurationMs });
    return value;
  });
}
