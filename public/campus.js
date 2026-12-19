async function mountCampusToggle(onChange) {
  const host = document.getElementById("campus-toggle");
  if (!host) return;
  const res = await fetch("/api/campuses");
  const data = await res.json();
  if (!data.ok) {
    host.textContent = data.error || "Could not load campuses";
    return;
  }
  const selected = data.selected || "";
  host.innerHTML = `<span>Campus</span>${(data.campuses || [])
    .map((campus) => {
      const active = campus.campusCode === selected;
      return `<button type="button" data-campus="${campus.campusCode}" class="${active ? "current" : ""}">${campus.campusCode}</button>`;
    })
    .join("")}`;
  host.querySelectorAll("button[data-campus]").forEach((button) => {
    button.addEventListener("click", async () => {
      const campusCode = button.getAttribute("data-campus");
      if (!campusCode || campusCode === selected) return;
      button.disabled = true;
      const saved = await fetch("/api/campus", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campusCode }),
      });
      const result = await saved.json();
      if (!result.ok) {
        host.textContent = result.error || "Could not save campus";
        return;
      }
      await mountCampusToggle(onChange);
      if (onChange) await onChange(campusCode);
    });
  });
}
