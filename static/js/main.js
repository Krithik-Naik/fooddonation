document.addEventListener("DOMContentLoaded", () => {
  const navToggle = document.querySelector(".nav-toggle");
  const nav = document.querySelector(".site-nav");
  if (navToggle && nav) {
    navToggle.addEventListener("click", () => {
      const open = nav.classList.toggle("is-open");
      navToggle.setAttribute("aria-expanded", String(open));
    });
  }

  document.querySelectorAll(".flash button").forEach((button) => {
    button.addEventListener("click", () => button.closest(".flash").remove());
  });

  const confirmDialog = document.querySelector("#confirm-dialog");
  const confirmMessage = document.querySelector("#confirm-dialog-message");
  const confirmAccept = document.querySelector("[data-confirm-accept]");
  const confirmCancel = document.querySelector("[data-confirm-cancel]");
  let pendingForm = null;

  if (confirmDialog && confirmMessage && confirmAccept && confirmCancel) {
    document.querySelectorAll("form[data-confirm]").forEach((form) => {
      form.addEventListener("submit", (event) => {
        if (form.dataset.confirmed === "true") {
          delete form.dataset.confirmed;
          return;
        }
        event.preventDefault();
        pendingForm = form;
        confirmMessage.textContent = form.dataset.confirm || "Are you sure you want to delete this record?";
        confirmDialog.showModal();
      });
    });

    confirmCancel.addEventListener("click", () => {
      pendingForm = null;
      confirmDialog.close();
    });

    confirmAccept.addEventListener("click", () => {
      const form = pendingForm;
      if (!form) {
        confirmDialog.close();
        return;
      }
      pendingForm = null;
      form.dataset.confirmed = "true";
      confirmDialog.close();
      form.requestSubmit();
    });

    confirmDialog.addEventListener("cancel", () => {
      pendingForm = null;
    });
  }

  const locateButton = document.querySelector("[data-locate]");
  const placeContainer = document.querySelector("[data-nearby-places]");
  const datalist = document.querySelector("#nearby-pickup-addresses");
  const addressInput = document.querySelector("#pickup-address");
  const addressStatus = document.querySelector("[data-address-status]");
  let generatedPickupAddress = "";
  let addressSuggestionTimer = null;
  let addressSuggestionController = null;
  let lastAddressSuggestionAt = 0;

  if (addressInput && datalist) {
    addressInput.addEventListener("input", () => {
      const query = addressInput.value.trim();
      window.clearTimeout(addressSuggestionTimer);
      if (addressSuggestionController) addressSuggestionController.abort();
      datalist.replaceChildren();
      if (query.length < 3) {
        if (addressStatus) addressStatus.textContent = "Type at least 3 characters for place suggestions.";
        return;
      }

      addressSuggestionTimer = window.setTimeout(async () => {
        const waitMs = Math.max(0, 1000 - (Date.now() - lastAddressSuggestionAt));
        if (waitMs) await new Promise((resolve) => window.setTimeout(resolve, waitMs));
        if (query !== addressInput.value.trim()) return;

        addressSuggestionController = new AbortController();
        if (addressStatus) addressStatus.textContent = "Finding matching places…";
        try {
          const url = new URL("https://nominatim.openstreetmap.org/search");
          url.search = new URLSearchParams({
            format: "jsonv2",
            addressdetails: "1",
            limit: "6",
            countrycodes: "in",
            q: query,
          }).toString();
          lastAddressSuggestionAt = Date.now();
          const response = await fetch(url, {
            headers: { Accept: "application/json" },
            signal: addressSuggestionController.signal,
          });
          if (!response.ok) throw new Error(`Place suggestion request failed with status ${response.status}`);
          const suggestions = await response.json();
          if (query !== addressInput.value.trim()) return;
          suggestions.forEach((place) => {
            const option = document.createElement("option");
            option.value = place.display_name;
            datalist.appendChild(option);
          });
          if (addressStatus) {
            addressStatus.textContent = suggestions.length
              ? "Choose a suggestion or continue entering the address."
              : "No matching places found. You can still enter the address manually.";
          }
        } catch (error) {
          if (error.name === "AbortError") return;
          console.error("Place autocomplete failed:", error);
          if (addressStatus) addressStatus.textContent = "Place suggestions are unavailable; you can enter the address manually.";
        }
      }, 700);
    });
  }

  if (placeContainer && addressInput) {
    placeContainer.addEventListener("change", () => {
      const selected = [...placeContainer.querySelectorAll('input[name="pickup_places"]:checked')]
        .map((checkbox) => checkbox.value);
      if (selected.length) {
        generatedPickupAddress = selected.join(" | ");
        addressInput.value = generatedPickupAddress;
      } else if (addressInput.value === generatedPickupAddress) {
        addressInput.value = "";
        generatedPickupAddress = "";
      }
    });
  }

  if (locateButton) {
    locateButton.addEventListener("click", () => {
      if (!navigator.geolocation) {
        window.alert("Location is not available in this browser. You can enter the coordinates manually.");
        return;
      }
      locateButton.disabled = true;
      locateButton.textContent = "Finding your location…";
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          document.querySelector("#latitude").value = coords.latitude.toFixed(6);
          document.querySelector("#longitude").value = coords.longitude.toFixed(6);
          locateButton.textContent = "Location added";
          locateButton.disabled = false;
          loadNearbyPickupPlaces(coords.latitude, coords.longitude);
        },
        () => {
          locateButton.textContent = "Use my current location";
          locateButton.disabled = false;
          window.alert("We couldn't access your location. Check your browser permission or enter coordinates manually.");
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    });
  }

  const stateSelect = document.querySelector("#pickup-state");
  const districtSelect = document.querySelector("#pickup-district");
  const districtStatus = document.querySelector("[data-district-status]");
  let districtLookupSequence = 0;
  const karnatakaDistricts = [
    "Bagalkote", "Ballari", "Belagavi", "Bengaluru Rural", "Bengaluru Urban", "Bidar",
    "Chamarajanagar", "Chikkaballapura", "Chikkamagaluru", "Chitradurga", "Dakshina Kannada",
    "Davanagere", "Dharwad", "Gadag", "Hassan", "Haveri", "Kalaburagi", "Kodagu",
    "Kolar", "Koppal", "Mandya", "Mysuru", "Raichur", "Ramanagara", "Shivamogga",
    "Tumakuru", "Udupi", "Uttara Kannada", "Vijayanagara", "Vijayapura", "Yadgir",
  ];

  if (stateSelect && districtSelect) {
    stateSelect.addEventListener("change", async () => {
      const state = stateSelect.value;
      const lookupId = ++districtLookupSequence;
      districtSelect.replaceChildren(new Option(state ? "Loading districts…" : "Select a state first", ""));
      districtSelect.disabled = true;
      if (placeContainer) placeContainer.replaceChildren();
      if (datalist) datalist.replaceChildren();
      if (addressInput && addressInput.value === generatedPickupAddress) addressInput.value = "";
      generatedPickupAddress = "";
      if (districtStatus) districtStatus.textContent = "";
      if (!state) return;

      if (state === "Karnataka") {
        addDistrictOptions(karnatakaDistricts);
        if (districtStatus) districtStatus.textContent = "Select a Karnataka district, then find its taluks and cities.";
        return;
      }

      if (districtStatus) districtStatus.textContent = `Loading districts for ${state}…`;
      try {
        const districts = await loadStateDistricts(state);
        if (lookupId !== districtLookupSequence) return;
        if (!districts.length) throw new Error("No districts were returned for this state");
        addDistrictOptions(districts);
        if (districtStatus) districtStatus.textContent = `Select a district in ${state}.`;
      } catch (error) {
        if (lookupId !== districtLookupSequence) return;
        console.error("District list lookup failed:", error);
        districtSelect.replaceChildren(new Option("District list unavailable", ""));
        if (districtStatus) districtStatus.textContent = "Could not load this state's district list. Try again or use the pickup address field.";
      }
    });

    districtSelect.addEventListener("change", () => {
      if (placeContainer) placeContainer.replaceChildren();
      if (datalist) datalist.replaceChildren();
      if (addressInput && addressInput.value === generatedPickupAddress) addressInput.value = "";
      generatedPickupAddress = "";
      if (districtStatus && districtSelect.value) {
        districtStatus.textContent = `Click Find taluks and cities to browse places in ${districtSelect.value}.`;
      }
    });
  }

  function addDistrictOptions(districts) {
    if (!districtSelect) return;
    districtSelect.replaceChildren(new Option("Select a district", ""));
    districts.forEach((district) => districtSelect.add(new Option(district, district)));
    districtSelect.disabled = false;
  }

  async function findAdministrativeBoundary(placeQuery) {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.search = new URLSearchParams({
      format: "jsonv2",
      limit: "8",
      addressdetails: "1",
      polygon_geojson: "0",
      countrycodes: "in",
      q: placeQuery,
    }).toString();
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Administrative boundary lookup failed with status ${response.status}`);
    const results = await response.json();
    return results.find((item) => (item.category || item.class) === "boundary"
      && item.type === "administrative"
      && item.osm_id
      && ["relation", "way"].includes(item.osm_type));
  }

  async function loadStateDistricts(state) {
    const boundary = await findAdministrativeBoundary(`${state}, India`);
    if (!boundary) throw new Error(`No boundary found for ${state}`);
    const areaId = (boundary.osm_type === "relation" ? 3600000000 : 2400000000) + Number(boundary.osm_id);
    const query = [
      "[out:json][timeout:25];",
      `area(${areaId})->.state;`,
      'relation(area.state)["boundary"="administrative"]["admin_level"~"^(5|6)$"]["name"];',
      "out tags;",
    ].join("\n");
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ data: query }),
    });
    if (!response.ok) throw new Error(`District list request failed with status ${response.status}`);
    const result = await response.json();
    const elements = result.elements || [];
    const levelFive = elements
      .filter((element) => element.tags?.admin_level === "5")
      .map((element) => element.tags.name)
      .filter(Boolean);
    const districts = levelFive.length ? levelFive : elements
      .filter((element) => element.tags?.admin_level === "6")
      .map((element) => element.tags.name)
      .filter(Boolean);
    return [...new Set(districts)].sort((left, right) => left.localeCompare(right));
  }

  const districtSearchButton = document.querySelector("[data-search-district]");
  if (districtSearchButton) {
    districtSearchButton.addEventListener("click", async () => {
      const state = stateSelect?.value.trim();
      const district = districtSelect?.value.trim();
      const status = districtStatus;
      if (!state || !district) {
        if (status) status.textContent = "Select both a state / UT and district to find local places.";
        return;
      }

      districtSearchButton.disabled = true;
      districtSearchButton.textContent = "Searching…";
      if (status) status.textContent = `Searching for taluks and cities in ${district}, ${state}…`;
      try {
        const foundPlaces = await loadDistrictPickupPlaces(state, district);
        if (status) {
          status.textContent = foundPlaces
            ? `Select one or more taluks or major cities in ${district}.`
            : `No taluks or major cities were listed for ${district}. You can enter the address manually.`;
        }
      } catch (error) {
        console.error("District place search failed:", error);
        if (status) status.textContent = "Place lookup unavailable.";
      } finally {
        districtSearchButton.disabled = false;
        districtSearchButton.textContent = "Find taluks and cities";
      }
    });
  }

  function renderPickupPlaceGroups(groups) {
    if (!placeContainer || !addressInput) return;
    if (addressInput.value === generatedPickupAddress) {
      addressInput.value = "";
      generatedPickupAddress = "";
    }
    placeContainer.replaceChildren();
    if (datalist) datalist.replaceChildren();

    let optionIndex = 0;
    groups.forEach(({ title, places }) => {
      if (!places.length) return;
      const heading = document.createElement("strong");
      heading.className = "nearby-place-group-title";
      heading.textContent = title;
      placeContainer.appendChild(heading);

      places.forEach(({ label, value }) => {
        const option = document.createElement("option");
        option.value = value;
        if (datalist) datalist.appendChild(option);

        const row = document.createElement("label");
        row.className = "nearby-place-option";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.name = "pickup_places";
        checkbox.value = value;
        checkbox.id = `pickup-place-${optionIndex++}`;
        const text = document.createElement("span");
        text.textContent = label;
        row.append(checkbox, text);
        placeContainer.appendChild(row);
      });
    });

    if (!optionIndex) {
      const empty = document.createElement("span");
      empty.className = "nearby-place-help";
      empty.textContent = "No places were found. Enter the pickup address manually.";
      placeContainer.appendChild(empty);
    }
  }

  async function loadDistrictPickupPlaces(state, district) {
    if (!placeContainer || !datalist) return;
    placeContainer.replaceChildren();
    const loading = document.createElement("span");
    loading.className = "nearby-place-help";
    loading.textContent = "Loading district places…";
    placeContainer.appendChild(loading);

    const boundary = await findAdministrativeBoundary(`${district}, ${state}, India`);
    if (!boundary) {
      throw new Error("No matching administrative district boundary was found");
    }

    const areaId = (boundary.osm_type === "relation" ? 3600000000 : 2400000000) + Number(boundary.osm_id);
    const districtRelationId = Number(boundary.osm_id);
    const query = [
      "[out:json][timeout:25];",
      `area(${areaId})->.district;`,
      "(",
      'relation(area.district)["boundary"="administrative"]["admin_level"~"^(6|7)$"]["name"];',
      'nwr(area.district)["place"~"^(city|town)$"]["name"];',
      ");",
      "out center 120;",
    ].join("\n");
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ data: query }),
    });
    if (!response.ok) throw new Error(`Place lookup failed with status ${response.status}`);
    const result = await response.json();

    const elements = result.elements || [];
    const taluks = new Map();
    elements.forEach((element) => {
      const tags = element.tags || {};
      const name = (tags.name || "").trim();
      if (!name || (element.type === "relation" && element.id === districtRelationId)) return;
      if (tags.boundary === "administrative" && ["6", "7"].includes(tags.admin_level)) {
        const value = `${name}, ${district}, ${state}, India`;
        taluks.set(name.toLocaleLowerCase(), { label: name, value });
      }
    });

    const cities = new Map();
    elements.forEach((element) => {
      const tags = element.tags || {};
      const name = (tags.name || "").trim();
      if (!name || !["city", "town"].includes(tags.place)) return;
      const subdistrict = [
        tags["addr:subdistrict"],
        tags["is_in:subdistrict"],
        tags["is_in:tehsil"],
      ].filter(Boolean).join(";").toLocaleLowerCase();
      const parentTaluk = [...taluks.keys()].find((key) => subdistrict.includes(key));
      const label = parentTaluk ? `${name} — ${taluks.get(parentTaluk).label}` : name;
      const value = `${name}, ${district}, ${state}, India`;
      cities.set(name.toLocaleLowerCase(), { label, value, parentTaluk });
    });

    const cityGroups = new Map();
    const districtCities = [];
    cities.forEach((place) => {
      if (place.parentTaluk) {
        const group = cityGroups.get(place.parentTaluk) || [];
        group.push({ label: place.label, value: place.value });
        cityGroups.set(place.parentTaluk, group);
      } else {
        districtCities.push({ label: place.label, value: place.value });
      }
    });

    const groups = [{
      title: "Taluks / subdistricts",
      places: [...taluks.values()],
    }];
    cityGroups.forEach((places, taluk) => {
      groups.push({ title: `Main cities and towns · ${taluks.get(taluk).label}`, places });
    });
    if (districtCities.length) {
      groups.push({ title: `Main cities and towns · ${district}`, places: districtCities });
    }
    renderPickupPlaceGroups(groups);
    return taluks.size + cities.size;
  }

  async function loadNearbyPickupPlaces(latitude, longitude) {
    if (!placeContainer) return;
    placeContainer.replaceChildren();
    const loading = document.createElement("span");
    loading.className = "nearby-place-help";
    loading.textContent = "Finding nearby places…";
    placeContainer.appendChild(loading);

    const filters = [
      '[office~"^(ngo|charity|association)$"]',
      '[amenity~"^(food_bank|community_centre|social_facility)$"]',
      '[social_facility~"^(food_bank|shelter)$"]',
      '[tourism~"^(hotel|motel|hostel|guest_house)$"]',
      '[amenity~"^(restaurant|fast_food)$"]',
    ];
    const selectors = filters.map((filter) => `nwr(around:5000,${latitude},${longitude})[name]${filter};`).join("\n");
    const query = `[out:json][timeout:20];(${selectors});out center 40;`;

    try {
      const response = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: new URLSearchParams({ data: query }),
      });
      if (!response.ok) throw new Error("Nearby-place search failed");

      const data = await response.json();
      const places = new Map();
      (data.elements || []).forEach((element) => {
        const tags = element.tags || {};
        const name = (tags.name || "").trim();
        if (!name) return;
        const addressParts = [
          tags["addr:housename"],
          tags["addr:housenumber"],
          tags["addr:street"],
          tags["addr:suburb"],
          tags["addr:city"],
        ].filter(Boolean);
        const placeAddress = addressParts.length ? `${name}, ${addressParts.join(", ")}` : name;
        places.set(placeAddress, { label: placeAddress, value: placeAddress });
      });

      renderPickupPlaceGroups([{ title: "Nearby places", places: [...places.values()] }]);
    } catch (error) {
      console.error("Nearby pickup search failed:", error);
      placeContainer.replaceChildren();
      const failed = document.createElement("span");
      failed.className = "nearby-place-help";
      failed.textContent = "Nearby places are unavailable right now. Enter the pickup address manually.";
      placeContainer.appendChild(failed);
    }
  }
});
