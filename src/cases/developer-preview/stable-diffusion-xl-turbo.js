const util = require("../../utils/util.js");
const DeveloperPreviewSample = require("./developer-preview-sample.js");
const pageElementTotal = require("../../page-elements/developer-preview.js");

class StableDiffusionXlTurbo extends DeveloperPreviewSample {
  constructor(config) {
    super(config, "stable-diffusion-xl-turbo");
    this.recordMemory = true;
    this.timeoutMultiplier = 3;
  }

  async run(page, backend, dataType, model) {
    const pageElement = pageElementTotal[this.sample];

    await Promise.race([
      (async () => {
        await util.waitForElementEnabled(page, pageElement.loadModelsButton);
        // The page ignores clicks made shortly after it loads, so click again until loading has started.
        for (let attempt = 1; ; attempt++) {
          await page.click(pageElement.loadModelsButton);
          try {
            await page.waitForFunction(
              (selector) => document.querySelector(selector).hasAttribute("disabled"),
              { timeout: 5000 },
              pageElement.loadModelsButton
            );
            break;
          } catch (error) {
            if (attempt >= 5)
              throw new Error(`${pageElement.loadModelsButton} click had no effect after ${attempt} attempts`);
          }
        }
        await util.waitForElementEnabled(page, pageElement.generateImageButton);
      })(),
      util.throwOnUncaughtException(page)
    ]);

    await Promise.race([
      (async () => {
        await util.waitForElementEnabled(page, pageElement.generateImageButton);
        await page.click(pageElement.generateImageButton);
        await util.delay(200);
        await page.waitForFunction(
          (selector) => {
            const element = document.querySelector(selector);
            return element?.textContent.trim().match(/^\d+\.?\d*\s*ms$/);
          },
          {},
          pageElement.data4
        );
        await util.delay(1000);
      })(),
      util.throwOnErrorLog(page),
      util.throwOnUncaughtException(page)
    ]);

    // Verify similarity
    const threshold = 75;
    for (let index = 0; index < 4; index++) {
      const canvasName = `stable-diffusion-xl-turbo-generation-${index}`;
      const { canvasPath } = await util.saveCanvasImage(page, pageElement[`imgCanvas${index}`], canvasName);

      const maxSimilarity = await util.checkImageGeneration(canvasPath, "stable-diffusion-xl-turbo");
      console.log(`The max similarity of this ${canvasName} is ${maxSimilarity}`);
      if (maxSimilarity < threshold) {
        throw new Error(
          `The generated image is significantly below expectations. Please review the image at: ${canvasPath}`
        );
      }
    }

    // The per-model run times are not reliable with IO binding (UNet returns before the GPU finishes), so only
    // the total time of generating an image is reported. run1 is cold, run2 is the average of the warm runs (images 2-4).
    const runs = [];
    for (let k = 1; k <= 4; k++) {
      runs.push(await page.$eval(pageElement[`runTotal${k}`], (el) => el.textContent));
    }
    // build is the total session create (compile) time of all models
    let build = 0;
    for (const name of ["textEncoder", "textEncoder2", "unet", "vae", "safetyChecker"]) {
      const time = Number(await page.$eval(pageElement[`${name}Create`], (el) => el.textContent.trim()));
      if (Number.isFinite(time)) build += time;
    }
    const result = { total: { build: build.toFixed(2), run1: Number(runs[0]).toFixed(2), run2: util.calculateAverage(runs.slice(1)) } };
    console.log(result);
    return result;
  }
}

module.exports = async function ({ config, backend, dataType, model }) {
  const instance = new StableDiffusionXlTurbo(config);
  return await instance.execute(backend, dataType, model);
};
