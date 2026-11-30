const util = require("../../utils/util.js");
const DeveloperPreviewSample = require("./developer-preview-sample.js");
const pageElementTotal = require("../../page-elements/developer-preview.js");

class StableDiffusionTurbo extends DeveloperPreviewSample {
  constructor(config) {
    super(config, "stable-diffusion-turbo");
    this.recordMemory = true;
    this.timeoutMultiplier = 3;
  }

  async run(page, backend, dataType, model) {
    const pageElement = pageElementTotal[this.sample];

    await Promise.race([
      (async () => {
        await util.waitForElementEnabled(page, pageElement["loadModelsButton"]);
        await page.click(pageElement["loadModelsButton"]);
        await util.waitForElementEnabled(page, pageElement["generateImageButton"]);
      })(),
      util.throwOnUncaughtException(page)
    ]);

    // One click generates 4 images one after another: run-1 is the first (cold) image, run-2 is the average of the other (warm) ones.
    await Promise.race([
      (async () => {
        await util.waitForElementEnabled(page, pageElement["generateImageButton"]);
        await page.click(pageElement["generateImageButton"]);
        await util.delay(200);
        // wait results (image 4 show)
        await page.waitForFunction(
          (selector) => {
            const element = document.querySelector(selector);
            return element?.textContent.trim().match(/^\d+\.?\d*\s*ms$/);
          },
          {},
          pageElement["data4"]
        );
        let image4Time = await page.$eval(pageElement["data4"], (el) => el.textContent);
        let checkCount = 0;
        while (image4Time.includes("...")) {
          await util.delay(1000);
          image4Time = await page.$eval(pageElement["data4"], (el) => el.textContent);
          checkCount++;
          if (checkCount > 60) break;
        }
        await util.delay(1000);
      })(),
      util.throwOnErrorLog(page),
      util.throwOnUncaughtException(page)
    ]);

    // Verify similarity
    const threshold = 75;
    for (let index = 0; index < 4; index++) {
      const canvasName = `stable-diffusion-turbo-generation-${index}`;
      const { canvasPath } = await util.saveCanvasImage(page, pageElement[`imgCanvas${index}`], canvasName);

      const maxSimilarity = await util.checkImageGeneration(canvasPath);
      console.log(`The max similarity of this ${canvasName} is ${maxSimilarity}`);
      if (maxSimilarity < threshold) {
        throw new Error(
          `The generated image is significantly below expectations. Please review the image at: ${canvasPath}`
        );
      }
    }

    const result = {};
    for (const modelName of ["textEncoder", "unet", "vaeDecoder", "safetyChecker"]) {
      const buildTime = await page.$eval(pageElement[`${modelName}Create`], (el) => el.textContent);
      const runs = [];
      for (let k = 1; k <= 4; k++) {
        runs.push(await page.$eval(pageElement[`${modelName}Run${k}`], (el) => el.textContent));
      }
      // The text encoder runs once for all images, so it has no warm run
      const groups = modelName === "textEncoder" ? [runs.slice(0, 1)] : [runs.slice(0, 1), runs.slice(1)];
      groups.forEach((values, i) => {
        result[`${modelName}-run-${i + 1}`] = {
          buildTime,
          first: Number(values[0]).toFixed(2),
          average: util.calculateAverage(values),
          median: util.getMedianValue(values),
          best: util.getBestValue(values)
        };
      });
    }

    console.log(result);
    return result;
  }
}

module.exports = async function ({ config, backend, dataType, model }) {
  const instance = new StableDiffusionTurbo(config);
  return await instance.execute(backend, dataType, model);
};
