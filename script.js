const DOWNLOAD_URL = "https://speed.cloudflare.com/__down";
const UPLOAD_URL = "https://speed.cloudflare.com/__up";
const BYTES_PER_MEGABIT = 1_000_000;

const startButton = document.querySelector("#start-button");
const buttonLabel = document.querySelector("#button-label");
const statusText = document.querySelector("#test-status");
const downloadGauge = document.querySelector("#download-gauge");
const downloadGaugeValue = document.querySelector("#download-gauge-value");
const uploadGauge = document.querySelector("#upload-gauge");
const uploadGaugeValue = document.querySelector("#upload-gauge-value");
const downloadResult = document.querySelector("#download-result");
const uploadResult = document.querySelector("#upload-result");
const pingResult = document.querySelector("#ping-result");
const errorMessage = document.querySelector("#error-message");

function formatNumber(value) {
  return value < 10 ? value.toFixed(2) : value.toFixed(1);
}

function setGauge(gauge, gaugeValue, value, label) {
  const progress = Math.min(Math.max(value, 0) / 300, 1) * 180;
  gauge.style.setProperty("--progress", `${progress}deg`);
  gauge.style.setProperty("--needle-angle", `${progress - 90}deg`);
  gauge.setAttribute("aria-label", `${label}: ${formatNumber(value)} Mbps`);
  gaugeValue.textContent = formatNumber(value);
}

function resetGauge(gauge, gaugeValue, label) {
  gauge.style.setProperty("--progress", "0deg");
  gauge.style.setProperty("--needle-angle", "-90deg");
  gauge.setAttribute("aria-label", `${label}: not tested`);
  gaugeValue.textContent = "--";
}

async function timedFetch(url, options = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20000);
  const startedAt = performance.now();

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      cache: "no-store",
      mode: "cors"
    });

    if (!response.ok) {
      throw new Error(`Speed test server returned ${response.status}.`);
    }

    return {
      response,
      startedAt,
      finish: () => window.clearTimeout(timeout)
    };
  } catch (error) {
    window.clearTimeout(timeout);
    if (error.name === "AbortError") {
      throw new Error("The speed test timed out. Please try again.");
    }
    throw error;
  }
}

async function measurePing() {
  const samples = [];

  for (let i = 0; i < 3; i += 1) {
    const url = `${DOWNLOAD_URL}?bytes=0&cacheBust=${Date.now()}-${i}`;
    const { response, startedAt, finish } = await timedFetch(url);
    try {
      await response.arrayBuffer();
      samples.push(performance.now() - startedAt);
    } finally {
      finish();
    }
  }

  return Math.round(samples.reduce((sum, sample) => sum + sample, 0) / samples.length);
}

async function measureDownload(onProgress) {
  const bytes = 5_000_000;
  const url = `${DOWNLOAD_URL}?bytes=${bytes}&cacheBust=${Date.now()}`;
  const { response, startedAt, finish } = await timedFetch(url);
  let downloadedBytes = 0;
  let elapsedSeconds;

  try {
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      let previousBytes = 0;
      let previousUpdateAt = startedAt;

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        downloadedBytes += value.byteLength;
        const now = performance.now();
        const intervalSeconds = (now - previousUpdateAt) / 1000;

        if (intervalSeconds >= 0.1 && downloadedBytes > previousBytes) {
          onProgress(((downloadedBytes - previousBytes) * 8) / BYTES_PER_MEGABIT / intervalSeconds);
          previousBytes = downloadedBytes;
          previousUpdateAt = now;
        }
      }
    } else {
      const data = await response.arrayBuffer();
      downloadedBytes = data.byteLength;
    }

    elapsedSeconds = (performance.now() - startedAt) / 1000;
  } finally {
    finish();
  }

  if (downloadedBytes === 0 || elapsedSeconds <= 0) {
    throw new Error("The download test returned no data.");
  }

  return (downloadedBytes * 8) / BYTES_PER_MEGABIT / elapsedSeconds;
}

function measureUpload(onProgress) {
  const bytes = 5_000_000;
  const data = new Uint8Array(bytes);
  const startedAt = performance.now();
  const request = new XMLHttpRequest();

  return new Promise((resolve, reject) => {
    request.open("POST", UPLOAD_URL);
    request.responseType = "arraybuffer";
    request.timeout = 20000;
    request.setRequestHeader("Content-Type", "application/octet-stream");

    request.upload.addEventListener("progress", (event) => {
      const elapsedSeconds = (performance.now() - startedAt) / 1000;
      if (event.loaded > 0 && elapsedSeconds > 0) {
        onProgress((event.loaded * 8) / BYTES_PER_MEGABIT / elapsedSeconds);
      }
    });

    request.addEventListener("load", () => {
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(`Speed test server returned ${request.status}.`));
        return;
      }

      const elapsedSeconds = (performance.now() - startedAt) / 1000;
      if (elapsedSeconds <= 0) {
        reject(new Error("The upload test did not complete."));
        return;
      }

      resolve((bytes * 8) / BYTES_PER_MEGABIT / elapsedSeconds);
    });

    request.addEventListener("error", () => {
      reject(new TypeError("Could not reach the speed test server."));
    });

    request.addEventListener("timeout", () => {
      reject(new Error("The speed test timed out. Please try again."));
    });

    request.addEventListener("abort", () => {
      reject(new Error("The upload test was cancelled."));
    });

    request.send(data);
  });
}

function showError(error) {
  errorMessage.hidden = false;
  if (error instanceof Error && error.message.includes("server returned 429")) {
    errorMessage.textContent = "The speed test service is temporarily busy. Please wait a moment and try again.";
  } else if (error instanceof TypeError) {
    errorMessage.textContent = "Could not reach the speed test server. Check your internet connection and try again.";
  } else {
    errorMessage.textContent = error.message || "The speed test could not be completed. Please try again.";
  }
}

startButton.addEventListener("click", async () => {
  startButton.disabled = true;
  buttonLabel.textContent = "Testing...";
  errorMessage.hidden = true;
  downloadResult.innerHTML = '-- <small>Mbps</small>';
  uploadResult.innerHTML = '-- <small>Mbps</small>';
  pingResult.innerHTML = '-- <small>ms</small>';
  resetGauge(downloadGauge, downloadGaugeValue, "Download");
  resetGauge(uploadGauge, uploadGaugeValue, "Upload");

  try {
    statusText.textContent = "Measuring ping...";
    const ping = await measurePing();
    pingResult.innerHTML = `${ping} <small>ms</small>`;

    statusText.textContent = "Measuring download speed...";
    const download = await measureDownload((speed) => {
      setGauge(downloadGauge, downloadGaugeValue, speed, "Download");
      downloadResult.innerHTML = `${formatNumber(speed)} <small>Mbps</small>`;
    });
    setGauge(downloadGauge, downloadGaugeValue, download, "Download");
    downloadResult.innerHTML = `${formatNumber(download)} <small>Mbps</small>`;

    statusText.textContent = "Measuring upload speed...";
    const upload = await measureUpload((speed) => {
      setGauge(uploadGauge, uploadGaugeValue, speed, "Upload");
      uploadResult.innerHTML = `${formatNumber(speed)} <small>Mbps</small>`;
    });
    setGauge(uploadGauge, uploadGaugeValue, upload, "Upload");
    uploadResult.innerHTML = `${formatNumber(upload)} <small>Mbps</small>`;

    statusText.textContent = "Test complete";
  } catch (error) {
    showError(error);
    statusText.textContent = "Test could not be completed";
  } finally {
    startButton.disabled = false;
    buttonLabel.textContent = "Run test again";
  }
});
