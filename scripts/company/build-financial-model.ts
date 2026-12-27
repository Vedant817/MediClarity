// P12 T12.6 — financial model builder (zero dependencies).
//
// Reads docs/company/model-inputs.json and writes
// docs/company/financial-model.csv plus a stdout summary (per-plan gross
// margins and month-24 position per scenario).
//
// Why JSON and not YAML: Node's built-in JSON.parse needs no YAML parser
// dependency, so this file runs with plain
// `node --experimental-strip-types scripts/company/build-financial-model.ts`
// and no installs. model-inputs.yaml is a human-readable mirror of the same
// values; keep the two in sync.
//
// Run from the repo root:
//   node --experimental-strip-types scripts/company/build-financial-model.ts
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type ScenarioName = "low" | "base" | "high";

interface ScenarioInputs {
  label: string;
  signupsMonth1: number;
  signupGrowthPctPerMonth: number;
  freeToProPctOfSignups: number;
  newLabTenantsPerMonth: number;
  proMonthlyChurnPct: number;
  labMonthlyChurnPct: number;
  reportsPerProPerMonth: number;
  reportsPerLabPerMonth: number;
  cogsPerReportUsd: number;
  cacProUsd: number;
  cacLabUsd: number;
  fixedInfraUsdPerMonth: number;
}

interface ModelInputs {
  currency: string;
  pricesUsd: {
    freeReportsPerMonthMax: number;
    proMonthly: number;
    proAnnual: number;
    labMonthly: number;
    labAnnual: number;
    labUsagePerReport: number;
    creditPackReports: number;
    creditPackPrice: number;
  };
  assumptions: {
    freeAvgReportsPerMonth: number;
    freeMonthlyRetention: number;
    paymentFeePct: number;
    paymentFeeFixedUsd: number;
    months: number;
  };
  scenarios: Record<ScenarioName, ScenarioInputs>;
}

const SCENARIOS: ScenarioName[] = ["low", "base", "high"];

function round2(value: number): string {
  return value.toFixed(2);
}

function paymentFee(revenue: number, transactions: number, inputs: ModelInputs): number {
  return (
    revenue * inputs.assumptions.paymentFeePct +
    transactions * inputs.assumptions.paymentFeeFixedUsd
  );
}

/** Gross margin for one averaging month at the scenario's volumes. */
function planMargins(
  scenario: ScenarioInputs,
  inputs: ModelInputs,
): { pro: number; lab: number; credit: number } {
  const p = inputs.pricesUsd;
  const proCogs = scenario.reportsPerProPerMonth * scenario.cogsPerReportUsd;
  const proFee = paymentFee(p.proMonthly, 1, inputs);
  const pro = ((p.proMonthly - proCogs - proFee) / p.proMonthly) * 100;

  const labRevenue = p.labMonthly + scenario.reportsPerLabPerMonth * p.labUsagePerReport;
  const labCogs = scenario.reportsPerLabPerMonth * scenario.cogsPerReportUsd;
  const labFee = paymentFee(labRevenue, 1, inputs);
  const lab = ((labRevenue - labCogs - labFee) / labRevenue) * 100;

  const creditRevenue = p.creditPackPrice;
  const creditCogs = p.creditPackReports * scenario.cogsPerReportUsd;
  const creditFee = paymentFee(creditRevenue, 1, inputs);
  const credit = ((creditRevenue - creditCogs - creditFee) / creditRevenue) * 100;
  return { pro, lab, credit };
}

function main(): void {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = join(scriptDir, "..", "..");
  const inputsPath = join(repoRoot, "docs", "company", "model-inputs.json");
  const outputPath = join(repoRoot, "docs", "company", "financial-model.csv");

  const inputs = JSON.parse(readFileSync(inputsPath, "utf8")) as ModelInputs;
  const months = inputs.assumptions.months;
  const prices = inputs.pricesUsd;

  const header =
    "month,scenario,signups_new,free_active,pro_active,lab_tenants," +
    "reports_free,reports_pro,reports_lab,reports_total,revenue_usd," +
    "cogs_variable_usd,payment_fees_usd,gross_profit_usd,fixed_infra_usd," +
    "acquisition_spend_usd,contribution_usd,mrr_usd,arr_usd,gross_margin_pct";
  const lines: string[] = [header];

  const month24: Record<string, string> = {};

  for (const name of SCENARIOS) {
    const s = inputs.scenarios[name];
    let signups = s.signupsMonth1;
    let freeActive = 0;
    let proActive = 0;
    let labTenants = 0;

    for (let month = 1; month <= months; month += 1) {
      if (month > 1) signups *= 1 + s.signupGrowthPctPerMonth;

      const newPro = signups * s.freeToProPctOfSignups;
      proActive = proActive * (1 - s.proMonthlyChurnPct) + newPro;
      labTenants = labTenants * (1 - s.labMonthlyChurnPct) + s.newLabTenantsPerMonth;
      freeActive = freeActive * inputs.assumptions.freeMonthlyRetention + (signups - newPro);

      const reportsFree = freeActive * inputs.assumptions.freeAvgReportsPerMonth;
      const reportsPro = proActive * s.reportsPerProPerMonth;
      const reportsLab = labTenants * s.reportsPerLabPerMonth;
      const reportsTotal = reportsFree + reportsPro + reportsLab;

      const revenuePro = proActive * prices.proMonthly;
      const revenueLab =
        labTenants * (prices.labMonthly + s.reportsPerLabPerMonth * prices.labUsagePerReport);
      const revenue = revenuePro + revenueLab;

      const cogs = reportsTotal * s.cogsPerReportUsd;
      const fees = paymentFee(revenue, proActive + labTenants, inputs);
      const grossProfit = revenue - cogs - fees;
      const acquisitionSpend = newPro * s.cacProUsd + s.newLabTenantsPerMonth * s.cacLabUsd;
      const contribution = grossProfit - s.fixedInfraUsdPerMonth - acquisitionSpend;
      const marginPct = revenue > 0 ? (grossProfit / revenue) * 100 : 0;

      const row = [
        String(month),
        name,
        round2(signups),
        round2(freeActive),
        round2(proActive),
        round2(labTenants),
        round2(reportsFree),
        round2(reportsPro),
        round2(reportsLab),
        round2(reportsTotal),
        round2(revenue),
        round2(cogs),
        round2(fees),
        round2(grossProfit),
        round2(s.fixedInfraUsdPerMonth),
        round2(acquisitionSpend),
        round2(contribution),
        round2(revenue),
        round2(revenue * 12),
        round2(marginPct),
      ];
      lines.push(row.join(","));

      if (month === months) {
        month24[name] =
          `${s.label}: MRR $${round2(revenue)} ARR $${round2(revenue * 12)} ` +
          `contribution $${round2(contribution)}/mo gross-margin ${round2(marginPct)}% ` +
          `(pro ${round2(proActive)} users, lab ${round2(labTenants)} tenants)`;
      }
    }
  }

  writeFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");

  console.log(
    `Wrote ${outputPath} (${lines.length - 1} monthly rows, ${months} months x ${SCENARIOS.length} scenarios)`,
  );
  for (const name of SCENARIOS) {
    console.log(month24[name]);
    const m = planMargins(inputs.scenarios[name], inputs);
    console.log(
      `  ${name} per-plan gross margin: Pro ${round2(m.pro)}% | Lab ${round2(m.lab)}% | 10-pack ${round2(m.credit)}%`,
    );
  }
}

main();
