const childProcess = require("child_process");
const os = require("os");
const path = require("path");

const juice = require("juice");
const { Liquid } = require("liquidjs");
const nodemailer = require("nodemailer");

const util = require("./util.js");
const env = util.getEnv();

async function renderResultsAsHTML(data) {
  const failuresSamples = [];
  const memoryConsumptionData = {};
  const tokenPerSecondResult = {};
  const realtimeResult = {};

  function traverse(obj, path = [], result) {
    for (const key in obj) {
      if (key === "error") {
        const variable = path.join("-");
        if (obj.error) {
          failuresSamples.push({ variable, error: obj[key] });
        }
      }
      // collect realtime ratio data
      else if (key === "realtime" && !obj["error"]) {
        const variable = path.join("-");
        realtimeResult[variable] = { realtime: obj[key] };
      }
      // collect text generation data (arrays of numbers, one per question) into the tokens per second table
      else if ((key === "ttft" || key === "tps") && Array.isArray(obj[key]) && !obj["error"]) {
        if (key === "ttft") {
          const variable = path.join("-");
          tokenPerSecondResult[variable] = { ttft: obj.ttft.join(", "), tokensPerSecond: (obj.tps ?? []).join(", ") };
        }
      }
      // collect performance data
      else if (
        path.length > 2 &&
        path.length === (path[0] === "samples" && path[1].startsWith("switch") ? 6 : 5) &&
        !obj["error"]
      ) {
        // remove useless attribute
        const variable = path.join("-");
        if (!result[variable]) {
          result[variable] = {};
        }
        if (Array.isArray(obj[key])) {
          obj[key] = obj[key].join(", ");
        }
        result[variable][key] = obj[key];
      }
      // collect memory data
      else if (key.startsWith("privateMemory") && !obj["error"]) {
        const variable = path.join("-");
        if (!memoryConsumptionData[variable]) {
          memoryConsumptionData[variable] = {};
        }
        memoryConsumptionData[variable][key] = obj[key];
      }
      // collect tokens per second data
      else if (key === "tokensPerSecond" && !obj["error"]) {
        const variable = path.join("-");
        tokenPerSecondResult[variable] = { tokensPerSecond: obj[key] };
      } else if (typeof obj[key] === "object" && obj[key] !== null) {
        traverse(obj[key], [...path, key], result);
      }
    }
  }

  let result = {};
  traverse({ samples: data.samples, "developer-preview": data["developer-preview"] }, [], result);
  const inferenceTimeResult = Object.fromEntries(Object.entries(result).filter(([_, value]) => value.inferenceTime));
  const firstAverageMedianBestResult = Object.fromEntries(Object.entries(result).filter(([_, value]) => value.average));
  let aggregatedFailures = {};
  for (let failure of failuresSamples) {
    aggregatedFailures[failure.variable] = {
      variable: failure.variable,
      error: failure.error
    };
  }

  const engine = new Liquid({
    root: path.resolve(__dirname, "../views")
  });
  engine.registerFilter("gb", (bytes) => {
    if (isNaN(bytes)) {
      return "-";
    }
    return (bytes / 1024 ** 3).toFixed(3);
  });
  return engine
    .renderFile("mail.liquid", {
      header: env.emailService.header?.replaceAll("{date}", util.getRunId().slice(0, 8)),
      failed: failuresSamples.length,
      total: new Set([
        ...Object.keys(result),
        ...Object.keys(tokenPerSecondResult),
        ...Object.keys(realtimeResult),
        ...Object.keys(aggregatedFailures)
      ]).size,
      failedCases: Object.values(aggregatedFailures),
      deviceInfo: data.deviceInfo,
      sessionCreate: data.sessionCreate,
      ortLibraryPath: data.ortLibraryPath,
      inferenceTimeResult,
      firstAverageMedianBestResult,
      tokenPerSecondResult,
      realtimeResult,
      memory: memoryConsumptionData,
      footer: env.emailService.footer,
      signature: env.emailService.signature ?? "WebNN Team"
    })
    .then(juice);
}

async function sendMail(subject, html, attachments) {
  let transporter = nodemailer.createTransport(env.emailService.serverConfig);
  try {
    await transporter.verify();
    await transporter.sendMail({
      from: env.emailService.from,
      to: env.emailService.to,
      subject,
      html,
      attachments
    });
  } catch (error) {
    console.error("Failed to send email:", error);
  } finally {
    transporter.close();
  }
}

async function report(results) {
  if (!env.emailService.to.length) {
    console.log("No email recipient, skipping.");
    return;
  }
  const hostname = env.hostname || os.hostname();
  const reportTime = util.getTimestamp(true);
  let subject = `[Sample Test][${results.deviceInfo.browser}][${results.deviceInfo.backend}] ${hostname} ${reportTime}`;

  try {
    await sendMail(subject, await renderResultsAsHTML(results), [
      {
        filename: `webnn-samples-test-results-${hostname}-${reportTime}.json`,
        content: JSON.stringify(results, null, 2)
      }
    ]);
    console.log(`Sent email to ${env.emailService.to}!`);
  } catch (error) {
    console.error(`Failed to send email: ${error.toString()}`);
  }
}

async function scpUpload(file, configLabel = "") {
  const hostDir = (env.hostname || os.hostname()) + (configLabel ? `-${configLabel}` : "");
  // The trends page only reads `<date>.json`, so drop the time/config-label parts of the file name.
  const targetDir = path.posix.join(env.scp.target, hostDir);
  const target = path.posix.join(targetDir, path.basename(file).substring(0, 8) + ".json");
  let [host, dir] = targetDir.split(":");
  // BatchMode makes ssh/scp fail instead of blocking on a password prompt when key auth is unavailable.
  const sshOptions = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
  try {
    childProcess.spawnSync("ssh", [...sshOptions, host, "mkdir", "-p", dir]);
    childProcess.spawnSync("scp", [...sshOptions, file, target]);
  } catch (error) {
    console.log(`error occur during scp result to server: ${error.toString()}`);
  }
}

module.exports = {
  report,
  scpUpload,
  renderResultsAsHTML
};
