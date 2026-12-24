const indiaDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" });

export function todayInIndia(date = new Date()) {
  return indiaDate.format(date);
}

export function parseInrPaise(value: string) {
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(value)) {
    throw new Error("Enter a valid INR amount with up to two decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
