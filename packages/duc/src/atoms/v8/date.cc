// SPDX-License-Identifier: Apache-2.0
// V8's Date, as the native runtime calls it (#1516): the points where V8's own date code
// (vendor/v8/src/date: date.cc, dateparser.cc) is bound to the runtime, written as V8 writes them,
// for the C++ front end to shave with V8's units. Each definition here takes the place of V8's
// definition of the same symbol: the shave takes a symbol from the first file that defines it,
// and this file is first.
//
// - Local time is UTC, as the runtime has it: the time zone cache V8 makes for its date cache
//   (`Intl::CreateTimeZoneCache`, ICU's in Node) is one whose offsets are 0 and whose zone is
//   named as ICU names UTC, "Coordinated Universal Time".
// - The isolate: there is none yet (DEC-DUC-V8-VALUES-001 stage A). Its date cache is one
//   `DateCache` here, made by V8's constructor. No embedder counts usage, so
//   `Isolate::CountUsage` does nothing.
// - Strings are the runtime's until stage A: V8's `ParseDateTimeString` (builtins-date.cc) is
//   given the string's UTF-16 code units, not a `String`.
#include <cmath>
#include <cstdint>
#include <limits>

#include "src/date/date.h"
#include "src/date/dateparser-inl.h"
#include "src/execution/isolate.h"
#include "src/objects/intl-objects.h"

namespace v8::internal {

void Isolate::CountUsage(v8::Isolate::UseCounterFeature) {}

namespace {
// UTC: no offset, no daylight saving time.
class UTCTimezoneCache final : public base::TimezoneCache {
 public:
  const char* LocalTimezone(double) override { return "Coordinated Universal Time"; }
  double DaylightSavingsOffset(double) override { return 0; }
  double LocalTimeOffset(double, bool) override { return 0; }
  void Clear(TimeZoneDetection) override {}
};
UTCTimezoneCache utc_timezone_cache;

DateCache* date_cache() {
  static DateCache cache;
  return &cache;
}
}  // namespace

base::TimezoneCache* Intl::CreateTimeZoneCache() { return &utc_timezone_cache; }

}  // namespace v8::internal

// V8's `ParseDateTimeString` (builtins-date.cc): a time value from a date string, NaN for one
// V8 does not read.
extern "C" double yk_v8_date_parse(const uint16_t* units, uint32_t length) {
  using namespace v8::internal;
  double out[DateParser::OUTPUT_SIZE];
  if (!DateParser::Parse(nullptr, v8::base::Vector<const v8::base::uc16>(units, length), out))
    return std::numeric_limits<double>::quiet_NaN();
  double const day = MakeDay(out[DateParser::YEAR], out[DateParser::MONTH], out[DateParser::DAY]);
  double const time = MakeTime(out[DateParser::HOUR], out[DateParser::MINUTE],
                               out[DateParser::SECOND], out[DateParser::MILLISECOND]);
  double date = MakeDate(day, time);
  if (std::isnan(out[DateParser::UTC_OFFSET])) {
    if (date >= -DateCache::kMaxTimeBeforeUTCInMs && date <= DateCache::kMaxTimeBeforeUTCInMs) {
      // `DateCache::ToUTC`, with the local offset 0.
      date = static_cast<double>(static_cast<int64_t>(date));
    } else {
      return std::numeric_limits<double>::quiet_NaN();
    }
  } else {
    date -= out[DateParser::UTC_OFFSET] * 1000.0;
  }
  return DateCache::TimeClip(date);
}

// A time value's fields, as V8's date cache breaks it down (a valid time value, as an integer, as
// V8's callers give it): year, month (from 0), day, weekday, hour, minute, second, millisecond,
// written through `fields`.
extern "C" void yk_v8_date_fields(double time, int* fields) {
  v8::internal::date_cache()->BreakDownTime(static_cast<int64_t>(time), fields, fields + 1, fields + 2, fields + 3,
                                            fields + 4, fields + 5, fields + 6, fields + 7);
}

// ECMA-262's MakeDate(MakeDay(year, month, day), MakeTime(hour, minute, second, ms)), then
// TimeClip: V8's (date.cc).
extern "C" double yk_v8_make_date(double year, double month, double day, double hour,
                                  double minute, double second, double ms) {
  using namespace v8::internal;
  return DateCache::TimeClip(MakeDate(MakeDay(year, month, day), MakeTime(hour, minute, second, ms)));
}

// V8's `ToDateString` (date.cc): a time value's string in one of its modes (`ToDateStringMode`:
// 0 the local date, 1 the local time, 2 both, 3 UTC's, 4 ISO 8601's), written to `out` (128
// bytes); its length.
extern "C" uint32_t yk_v8_date_to_string(double time, int mode, char* out) {
  using namespace v8::internal;
  DateBuffer s = ToDateString(time, date_cache(), static_cast<ToDateStringMode>(mode));
  uint32_t n = static_cast<uint32_t>(s.size());
  if (n > 127) n = 127;
  for (uint32_t i = 0; i < n; i++) out[i] = s.data()[i];
  return n;
}
