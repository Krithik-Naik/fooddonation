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
});
