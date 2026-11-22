import * as maplibregl from "https://unpkg.com/maplibre-gl@6.18.0/dist/maplibre-gl.mjs";

const mapElement = document.getElementById("food-map");
const statusElement = document.querySelector("[data-place-status]");
const resultElement = document.querySelector("[data-place-results]");
const searchForm = document.querySelector("[data-place-search]");
const searchButton = searchForm?.querySelector('button[type="submit"]');
const areaInput = document.querySelector("[data-place-area]");
const categoryInput = document.querySelector("[data-place-type]");
const donationMarkers = [];
const placeMarkers = [];
const requestCache = new Map();
const cacheDurationMs = 30 * 60 * 1000;
const searchRadiusMeters = 5000;
let currentLocation = null;
let userMarker = null;
let lastPlacesSearchLocation = null;
let lastGeocodeRequestAt = 0;
let placeSearchInProgress = false;

const searchCategories = {
  community: {
    label: "NGOs, charities and food banks",
    markerClass: "map-marker-community",
    filters: [
      '[office~"^(ngo|charity|association)$"]',
      '[amenity~"^(food_bank|community_centre|social_facility)$"]',
      '[social_facility~"^(food_bank|shelter)$"]',
    ],
  },
  hotel: {
    label: "Hotels",
    markerClass: "map-marker-hotel",
    filters: ['[tourism~"^(hotel|motel|hostel|guest_house)$"]'],
  },
  restaurant: {
    label: "Restaurants",
    markerClass: "map-marker-restaurant",
    filters: ['[amenity~"^(restaurant|fast_food)$"]'],
  },
  hotel_restaurant: {
    label: "Hotels and restaurants",
    markerClass: "map-marker-hotel",
    filters: [
      '[tourism~"^(hotel|motel|hostel|guest_house)$"]',
      '[amenity~"^(restaurant|fast_food)$"]',
    ],
  },
  all: {
    label: "NGOs, hotels and restaurants",
    markerClass: "map-marker-community",
    filters: [
      '[office~"^(ngo|charity|association)$"]',
      '[amenity~"^(food_bank|community_centre|social_facility)$"]',
      '[social_facility~"^(food_bank|shelter)$"]',
      '[tourism~"^(hotel|motel|hostel|guest_house)$"]',
      '[amenity~"^(restaurant|fast_food)$"]',
    ],
  },
};

const map = new maplibregl.Map({
  container: mapElement,
  style: {
    version: 8,
    sources: {
      openstreetmap: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      },
    },
    layers: [{ id: "openstreetmap", type: "raster", source: "openstreetmap" }],
  },
  center: [0, 20],
  zoom: 2,
  maxZoom: 19,
});

map.addControl(new maplibregl.NavigationControl(), "top-right");

const donationBounds = new maplibregl.LngLatBounds();
const donations = (window.foodDonationMarkers || []).filter(
  (item) => Number.isFinite(item.lat) && Number.isFinite(item.lng)
);

donations.forEach((item) => {
  const markerElement = createMarkerElement("map-marker-donation", `Food donation: ${item.name}`);
  const marker = new maplibregl.Marker({ element: markerElement, anchor: "bottom" })
    .setLngLat([item.lng, item.lat])
    .setPopup(new maplibregl.Popup({ offset: 18 }).setDOMContent(donationPopup(item)))
    .addTo(map);
  donationMarkers.push({ item, marker });
  donationBounds.extend([item.lng, item.lat]);
});

if (!donationBounds.isEmpty()) {
  map.fitBounds(donationBounds, { padding: 48, maxZoom: 12 });
}

map.once("load", () => {
  if (searchButton) searchButton.disabled = false;
});

map.on("error", (event) => {
  console.error("MapLibre map error:", event.error);
  if (statusElement && map.isStyleLoaded() === false) {
    statusElement.textContent = "The map could not load. Check your internet connection and refresh the page.";
  }
});

if (searchForm && searchButton && statusElement && resultElement && areaInput && categoryInput) {
  searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (placeSearchInProgress) return;
    const area = areaInput.value.trim();
    const category = searchCategories[categoryInput.value];
    if (!category) return;

    if (!area && !currentLocation) {
      statusElement.textContent = "Enter a city or area, or choose Find my location first.";
      return;
    }

    placeSearchInProgress = true;
    searchButton.disabled = true;
    searchButton.textContent = "Searching…";
    statusElement.textContent = `Searching OpenStreetMap for ${category.label.toLowerCase()}…`;
    resultElement.replaceChildren();
    clearPlaceMarkers();

    try {
      const location = area ? await geocodeArea(area) : currentLocation;
      if (!location) {
        statusElement.textContent = `No matching city or area found for "${area}". Try a more specific location.`;
        return;
      }
      if (!area) lastPlacesSearchLocation = { lat: location.lat, lon: location.lon };

      const cacheKey = `places:${categoryInput.value}:${location.lat.toFixed(3)},${location.lon.toFixed(3)}`;
      const places = await cachedRequest(cacheKey, () => (
        searchOpenStreetMap(category.filters, location, categoryInput.value)
      ));
      if (!places.length) {
        statusElement.textContent = `No mapped ${category.label.toLowerCase()} found within 5 km of ${area || "your location"}. Try another area.`;
        return;
      }

      const bounds = new maplibregl.LngLatBounds();
      places.forEach((place) => {
        const placeCategory = searchCategories[place.categoryKey] || category;
        const markerElement = createMarkerElement(placeCategory.markerClass, `${placeCategory.label}: ${place.name}`);
        const marker = new maplibregl.Marker({ element: markerElement, anchor: "bottom" })
          .setLngLat([place.lon, place.lat])
          .setPopup(new maplibregl.Popup({ offset: 18 }).setDOMContent(placePopup(place, placeCategory.label, location)))
          .addTo(map);
        placeMarkers.push(marker);
        bounds.extend([place.lon, place.lat]);
        addPlaceResult(place, location, marker);
      });

      map.fitBounds(bounds, { padding: 60, maxZoom: 15 });
      if (places.length === 1) map.setZoom(15);
      statusElement.textContent = `Found ${places.length} mapped location${places.length === 1 ? "" : "s"} for ${category.label.toLowerCase()} within 5 km of ${area || "your location"}. Coordinates are from OpenStreetMap; building pins may mark the mapped center.`;
    } catch (error) {
      console.error("OpenStreetMap place search failed:", error);
      statusElement.textContent = "Place search is temporarily unavailable. Please try again in a moment.";
    } finally {
      placeSearchInProgress = false;
      searchButton.disabled = false;
      searchButton.textContent = "Find locations";
    }
  });
}

const locateButton = document.querySelector("[data-locate-user]");
if (locateButton) {
  let locationWatchId = null;

  locateButton.addEventListener("click", () => {
    if (locationWatchId !== null) {
      navigator.geolocation.clearWatch(locationWatchId);
      locationWatchId = null;
      locateButton.textContent = "⌖ Find my location";
      locateButton.setAttribute("aria-pressed", "false");
      if (statusElement) statusElement.textContent = "Live location updates stopped. Your last position remains on the map.";
      return;
    }

    if (!navigator.geolocation) {
      statusElement.textContent = "Location is not available in this browser. Enter a city or area to search instead.";
      return;
    }

    locateButton.disabled = true;
    locateButton.textContent = "Finding your location…";
    locationWatchId = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const firstFix = currentLocation === null;
        currentLocation = { lat: coords.latitude, lon: coords.longitude };
        if (!userMarker) {
          const markerElement = createMarkerElement("map-marker-user", "Your live location");
          userMarker = new maplibregl.Marker({ element: markerElement, anchor: "bottom" })
            .setLngLat([currentLocation.lon, currentLocation.lat])
            .addTo(map);
        } else {
          userMarker.setLngLat([currentLocation.lon, currentLocation.lat]);
        }
        donationMarkers.forEach(({ item, marker }) => {
          const distance = haversineKm(currentLocation.lat, currentLocation.lon, item.lat, item.lng);
          marker.setPopup(new maplibregl.Popup({ offset: 18 }).setDOMContent(donationPopup(item, distance)));
          const distanceLabel = document.querySelector(`[data-distance-id="${item.id}"]`);
          if (distanceLabel) distanceLabel.textContent = ` · ${distance.toFixed(1)} km away`;
        });
        locateButton.disabled = false;
        locateButton.textContent = "Stop live location";
        locateButton.setAttribute("aria-pressed", "true");
        if (firstFix) {
          map.flyTo({ center: [currentLocation.lon, currentLocation.lat], zoom: 14 });
        } else {
          map.easeTo({ center: [currentLocation.lon, currentLocation.lat], duration: 500 });
        }
        const movedForSearch = lastPlacesSearchLocation
          && haversineKm(
            lastPlacesSearchLocation.lat, lastPlacesSearchLocation.lon,
            currentLocation.lat, currentLocation.lon
          ) >= 1;
        if ((firstFix || movedForSearch) && areaInput && !areaInput.value.trim()
            && searchForm && searchButton && !placeSearchInProgress) {
          searchForm.requestSubmit();
        } else if (statusElement) {
          statusElement.textContent = "Live location is active. Your position on the map updates as you move.";
        }
      },
      (error) => {
        if (locationWatchId !== null) navigator.geolocation.clearWatch(locationWatchId);
        locationWatchId = null;
        locateButton.disabled = false;
        locateButton.textContent = "⌖ Find my location";
        locateButton.setAttribute("aria-pressed", "false");
        if (statusElement) {
          const message = error.code === 1
            ? "Allow location access in your browser settings, or enter a city or area."
            : "Your location is unavailable right now. Try again or enter a city or area.";
          statusElement.textContent = currentLocation
            ? `Live location updates stopped. ${message}`
            : message;
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 }
    );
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
    return {
      lat,
      lon,
      label: results[0].display_name,
    };
  });
}

async function searchOpenStreetMap(filters, location, fallbackCategoryKey) {
  const selectors = filters.map((filter) => (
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
    const point = element.center || element;
    const categoryKey = placeCategoryKey(tags) || fallbackCategoryKey;
    const category = searchCategories[categoryKey];
    return {
      id: `${element.type}/${element.id}`,
      name: tags.name || "Unnamed place",
      lat: Number(point.lat),
      lon: Number(point.lon),
      categoryKey,
      categoryLabel: category ? category.label : "Nearby place",
      address: placeAddress(tags),
      phone: tags.phone || tags["contact:phone"] || tags.mobile || tags["contact:mobile"] || "",
      website: tags.website || tags["contact:website"] || "",
      osmUrl: `https://www.openstreetmap.org/${element.type}/${element.id}`,
    };
  }).filter((place) => Number.isFinite(place.lat) && Number.isFinite(place.lon))
    .map((place) => ({
      ...place,
      distanceKm: haversineKm(location.lat, location.lon, place.lat, place.lon),
    }))
    .sort((left, right) => left.distanceKm - right.distanceKm)
    .slice(0, 40);
}

function placeCategoryKey(tags) {
  if (/^(ngo|charity|association)$/.test(tags.office || "")
      || /^(food_bank|community_centre|social_facility)$/.test(tags.amenity || "")
      || /^(food_bank|shelter)$/.test(tags.social_facility || "")) return "community";
  if (/^(hotel|motel|hostel|guest_house)$/.test(tags.tourism || "")) return "hotel";
  if (/^(restaurant|fast_food)$/.test(tags.amenity || "")) return "restaurant";
  return null;
}

function cachedRequest(key, load) {
  const cached = requestCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
  return load().then((value) => {
    requestCache.set(key, { value, expiresAt: Date.now() + cacheDurationMs });
    return value;
  });
}

function clearPlaceMarkers() {
  placeMarkers.forEach((marker) => marker.remove());
  placeMarkers.length = 0;
}

function createMarkerElement(className, label) {
  const marker = document.createElement("button");
  marker.type = "button";
  marker.className = `map-marker ${className}`;
  marker.setAttribute("aria-label", label);
  marker.title = label;
  return marker;
}

function donationPopup(item, distance) {
  const content = document.createElement("div");
  content.className = "map-info";
  const title = document.createElement("strong");
  title.textContent = item.name;
  content.appendChild(title);
  const detail = document.createElement("p");
  detail.textContent = `${item.quantity} ${item.unit} · ${item.address}`;
  content.appendChild(detail);
  if (Number.isFinite(distance)) appendTextDetail(content, "Distance", `${distance.toFixed(1)} km`);
  if (item.phone) appendTextDetail(content, "Phone", item.phone);
  if (item.email) appendTextDetail(content, "Email", item.email);
  const link = document.createElement("a");
  link.href = item.url;
  link.textContent = "View donation";
  content.appendChild(link);
  return content;
}

function placePopup(place, category, origin) {
  const content = document.createElement("div");
  content.className = "map-info";
  const title = document.createElement("strong");
  title.textContent = place.name;
  content.appendChild(title);
  appendTextDetail(content, "Type", category);
  if (place.address) appendTextDetail(content, "Address", place.address);
  appendTextDetail(content, "Coordinates", formatCoordinates(place));
  if (place.phone) {
    appendLinkDetail(content, "Phone", place.phone, `tel:${place.phone.replace(/[^\d+*#,;]/g, "")}`);
  } else {
    appendTextDetail(content, "Phone", "Not listed in OpenStreetMap");
  }
  if (place.website && /^https?:\/\//i.test(place.website)) appendExternalLink(content, "Website", place.website);
  appendExternalLink(content, "Open pin in OpenStreetMap", osmLocationUrl(place));
  appendExternalLink(content, "OpenStreetMap listing", place.osmUrl);
  const directions = document.createElement("a");
  directions.href = osmDirectionsUrl(origin, place);
  directions.textContent = "Directions";
  directions.target = "_blank";
  directions.rel = "noopener noreferrer";
  content.appendChild(directions);
  return content;
}

function addPlaceResult(place, origin, marker) {
  const card = document.createElement("article");
  card.className = "map-place-card";
  const title = document.createElement("h3");
  title.textContent = place.name;
  card.appendChild(title);
  const type = document.createElement("p");
  type.textContent = place.categoryLabel;
  card.appendChild(type);
  if (place.address) {
    const address = document.createElement("p");
    address.textContent = place.address;
    card.appendChild(address);
  }
  const coordinates = document.createElement("p");
  coordinates.textContent = `Coordinates: ${formatCoordinates(place)}`;
  card.appendChild(coordinates);
  const distance = document.createElement("p");
  distance.textContent = `${place.distanceKm.toFixed(1)} km away`;
  card.appendChild(distance);
  const phone = document.createElement("p");
  phone.className = "map-place-phone";
  if (place.phone) {
    const phoneLink = document.createElement("a");
    phoneLink.href = `tel:${place.phone.replace(/[^\d+*#,;]/g, "")}`;
    phoneLink.textContent = `Call: ${place.phone}`;
    phone.appendChild(phoneLink);
  } else {
    phone.textContent = "Phone: not listed";
  }
  card.appendChild(phone);
  const actions = document.createElement("div");
  actions.className = "map-place-actions";
  const showButton = document.createElement("button");
  showButton.className = "text-button";
  showButton.type = "button";
  showButton.textContent = "Show on map";
  showButton.addEventListener("click", () => {
    map.flyTo({ center: [place.lon, place.lat], zoom: 15 });
    marker.togglePopup();
  });
  actions.appendChild(showButton);
  const directions = document.createElement("a");
  directions.href = osmDirectionsUrl(origin, place);
  directions.target = "_blank";
  directions.rel = "noopener noreferrer";
  directions.textContent = "Directions ↗";
  actions.appendChild(directions);
  const exactLocation = document.createElement("a");
  exactLocation.href = osmLocationUrl(place);
  exactLocation.target = "_blank";
  exactLocation.rel = "noopener noreferrer";
  exactLocation.textContent = "Open pin ↗";
  actions.appendChild(exactLocation);
  card.appendChild(actions);
  resultElement.appendChild(card);
}

function formatCoordinates(place) {
  return `${place.lat.toFixed(6)}, ${place.lon.toFixed(6)}`;
}

function osmLocationUrl(place) {
  return `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lon}#map=19/${place.lat}/${place.lon}`;
}

function placeAddress(tags) {
  if (tags["addr:full"]) return tags["addr:full"];
  return [
    [tags["addr:housenumber"], tags["addr:street"] || tags["addr:place"]].filter(Boolean).join(" "),
    tags["addr:suburb"],
    tags["addr:city"] || tags["addr:town"] || tags["addr:village"],
    tags["addr:district"] || tags["addr:state"],
    tags["addr:postcode"],
  ].filter(Boolean).join(", ");
}

function appendTextDetail(container, label, value) {
  const paragraph = document.createElement("p");
  paragraph.textContent = `${label}: ${value}`;
  container.appendChild(paragraph);
}

function appendLinkDetail(container, label, text, href) {
  const paragraph = document.createElement("p");
  paragraph.append(`${label}: `);
  const link = document.createElement("a");
  link.href = href;
  link.textContent = text;
  paragraph.appendChild(link);
  container.appendChild(paragraph);
}

function appendExternalLink(container, label, href) {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = label;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  container.appendChild(link);
}

function osmDirectionsUrl(origin, place) {
  const route = `${origin.lat},${origin.lon};${place.lat},${place.lon}`;
  return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${encodeURIComponent(route)}`;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const deltaLat = radians(lat2 - lat1);
  const deltaLon = radians(lon2 - lon1);
  const value = Math.sin(deltaLat / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(deltaLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}
