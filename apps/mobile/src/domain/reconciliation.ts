import { formatRupees } from "./money";

export function compareWithStatement(appBalance: bigint, statementBalance: bigint) {
  const difference = appBalance - statementBalance;
  if (difference === 0n) return { matches: true, message: "FinOSA matches the statement." };
  const size = formatRupees(difference < 0n ? -difference : difference);
  return { matches: false, message: `FinOSA shows ${size} ${difference > 0n ? "more" : "less"} than the statement.` };
}
