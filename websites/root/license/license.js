const downloadButton = document.querySelector("[data-action='download-license']");
const licenseTextElement = document.querySelector("[data-license-text]");
const tokenInputs = Array.from(document.querySelectorAll("[data-token]"));

const licenseTemplate = licenseTextElement?.textContent ?? "";
const currentYear = String(new Date().getFullYear());

const getLicenseText = () => licenseTextElement?.textContent?.trim() ?? "";

const renderLicenseText = () => {
	if (!licenseTextElement) return;

	let rendered = licenseTemplate;
	tokenInputs.forEach((input) => {
		const token = input.dataset.token;
		if (!token) return;

		const value = input.value.trim();
		rendered = rendered.replaceAll(`{${token}}`, value || `{${token}}`);
	});

	licenseTextElement.textContent = rendered;
};

if (licenseTextElement && tokenInputs.length > 0) {
	tokenInputs.forEach((input) => {
		if (input.dataset.token === "year") {
			input.placeholder = currentYear;
			if (!input.value) input.value = currentYear;
		}

		input.addEventListener("input", renderLicenseText);
	});

	renderLicenseText();
}

if (downloadButton && licenseTextElement) {
	downloadButton.addEventListener("click", () => {
		const text = getLicenseText();
		if (!text) return;

		const filename = downloadButton.getAttribute("data-filename") || "LICENSE.txt";
		const blob = new Blob([`${text}\n`], { type: "text/plain;charset=utf-8" });
		const url = URL.createObjectURL(blob);

		const link = document.createElement("a");
		link.href = url;
		link.download = filename;
		document.body.appendChild(link);
		link.click();
		link.remove();

		URL.revokeObjectURL(url);
	});
}