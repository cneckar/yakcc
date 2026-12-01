// String.prototype.toUpperCase and toLowerCase as V8 calls ICU for them (Intl::ConvertToUpper and
// ConvertToLower, V8_INTL_SUPPORT, as Node builds it): u_strToUpper and u_strToLower with the
// locale "", the root locale, whose case mapping needs no data file (ucase's tables are compiled
// in). These are that call's own path in ICU (ustrcase_locale.cpp), without the default locale's
// lookup a null locale would take. Each returns the result's length; *err, ICU's UErrorCode.
#include "ucase.h"
#include "ucasemap_imp.h"

extern "C" {

int32_t yk_icu_to_upper(char16_t *dest, int32_t cap, const char16_t *src, int32_t n, int32_t *err) {
  UErrorCode e = U_ZERO_ERROR;
  const int32_t r = ustrcase_mapWithOverlap(UCASE_LOC_ROOT, 0, UCASEMAP_BREAK_ITERATOR_NULL dest,
                                            cap, src, n, ustrcase_internalToUpper, e);
  *err = e;
  return r;
}

int32_t yk_icu_to_lower(char16_t *dest, int32_t cap, const char16_t *src, int32_t n, int32_t *err) {
  UErrorCode e = U_ZERO_ERROR;
  const int32_t r = ustrcase_mapWithOverlap(UCASE_LOC_ROOT, 0, UCASEMAP_BREAK_ITERATOR_NULL dest,
                                            cap, src, n, ustrcase_internalToLower, e);
  *err = e;
  return r;
}
}
