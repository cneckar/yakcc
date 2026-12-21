// Locale (#2153 Step B): what a native program does with the locale methods and Intl, with a C
// library and without one. Each line is the operation's result or the error it threw.
const line = (name, f) => {
  try {
    console.log(name, String(f()));
  } catch (e) {
    console.log(name, "threw", e instanceof Error ? e.message : String(e));
  }
};
line("Number toLocaleString", () => (1234567.891).toLocaleString());
line("Number toLocaleString de-DE", () => (1234.5).toLocaleString("de-DE"));
line("Date toLocaleString", () => new Date(0).toLocaleString("en-US", { timeZone: "UTC" }));
line("Date toLocaleDateString", () => new Date(0).toLocaleDateString("en-US", { timeZone: "UTC" }));
line("Date toLocaleTimeString", () => new Date(0).toLocaleTimeString("en-US", { timeZone: "UTC" }));
line("String localeCompare", () => "a".localeCompare("b"));
line("String toLocaleUpperCase", () => "istanbul".toLocaleUpperCase("tr-TR"));
line("Array toLocaleString", () => [1, 2.5].toLocaleString());
line("Intl", () => typeof Intl);
line("Intl.NumberFormat", () => new Intl.NumberFormat("de-DE").format(1234.5));
