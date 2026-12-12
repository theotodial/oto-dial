package com.otodial.app.data

import org.json.JSONObject

/** One result from GET /api/numbers/search (telnyxNumbers.js: phone_number, monthly_cost, number_type, region_information…). */
data class AvailableNumber(
    val phone: String, val monthlyCost: Double?, val type: String?, val city: String?, val state: String?,
    val features: List<String>, val countryCode: String,
) {
    val areaCode get() = Phone.key(phone).take(3)
    val locality: String get() = listOfNotNull(city?.takeIf { it.isNotBlank() }, state?.takeIf { it.isNotBlank() }).joinToString(", ")
        .ifBlank { AreaCodes.lookup(areaCode)?.let { it.city + ", " + it.state } ?: "" }
    val typeLabel get() = when (type?.lowercase()) { "toll_free", "toll-free", "tollfree" -> "Toll-free"; "mobile" -> "Mobile"; null, "" -> "Local"; else -> type.replaceFirstChar { it.uppercase() }.replace('_', ' ') }
    val sms get() = features.isEmpty() || features.any { it.contains("sms", true) }
    val voice get() = features.isEmpty() || features.any { it.contains("voice", true) }
}

data class NumberCountry(val code: String, val name: String, val enabled: Boolean)

/** Outcome of a search: the list, or why there isn't one (no plan, limit reached, coming soon…). */
data class NumberSearchResult(
    val numbers: List<AvailableNumber> = emptyList(), val error: String? = null,
    val needsPlan: Boolean = false, val limitReached: Boolean = false, val comingSoon: Boolean = false, val message: String? = null,
)

/** What the user typed, turned into the backend's two filters (areaCode, searchPattern). */
data class NumberQuery(val areaCode: String?, val pattern: String?) {
    fun toQueryString(country: String): String {
        val parts = mutableListOf<String>()
        areaCode?.let { parts += "areaCode=$it" }
        pattern?.let { parts += "searchPattern=$it" }
        parts += "country=" + country
        return parts.joinToString("&")
    }
    companion object {
        /** "415" -> area code; "(415) 55" -> area code 415 + pattern 55; "7777" -> pattern (digits anywhere); text -> none (use suggestions). */
        fun parse(input: String): NumberQuery {
            val d = input.filter { it.isDigit() }.let { if (it.length == 11 && it.startsWith("1")) it.substring(1) else it }
            return when {
                d.isEmpty() -> NumberQuery(null, null)
                d.length == 3 && d[0] in '2'..'9' -> NumberQuery(d, null)
                d.length > 3 && input.trim().let { it.startsWith("(") || it.startsWith("+1") || it.contains('-') || it.contains(' ') } && d[0] in '2'..'9' ->
                    NumberQuery(d.take(3), d.drop(3).take(7).ifEmpty { null })
                else -> NumberQuery(null, d.take(10))
            }
        }
    }
}

object NumberParse {
    fun search(code: Int, json: JSONObject?, error: String?): NumberSearchResult {
        val err = error ?: json?.str("error")
        if (code == 403 && err?.contains("subscription", true) == true) return NumberSearchResult(needsPlan = true, error = "Choose a plan to get your Otodial number.")
        if (code == 400 && err?.contains("limit", true) == true) return NumberSearchResult(limitReached = true, error = "You've reached your plan's number limit.")
        if (json?.optBoolean("comingSoon") == true) return NumberSearchResult(comingSoon = true, message = json.str("message") ?: "Numbers in this country are coming soon.")
        if (code !in 200..299) return NumberSearchResult(error = err ?: "Couldn't search numbers. Please try again.")
        val list = json?.optJSONArray("numbers").objects().mapNotNull { j ->
            val phone = j.str("phone_number") ?: j.str("phoneNumber") ?: return@mapNotNull null
            val region = j.optJSONObject("region_information")
            val feats = j.optJSONArray("features")?.let { a -> (0 until a.length()).mapNotNull { i -> a.optString(i).takeIf { s -> s.isNotBlank() && s != "null" } } } ?: emptyList()
            AvailableNumber(phone, j.finiteDouble("monthly_cost"), j.str("number_type"),
                j.str("locality") ?: region?.str("region_name")?.takeIf { region.str("region_type") in setOf("rate_center", "locality") },
                j.str("administrative_area") ?: region?.str("region_name")?.takeIf { region.str("region_type") == "state" },
                feats, j.txt("countryCode", "US"))
        }.distinctBy { Phone.key(it.phone) }
        return NumberSearchResult(list, message = if (list.isEmpty()) "No numbers found. Try another area code or city." else null)
    }

    fun countries(json: JSONObject?): List<NumberCountry> = json?.optJSONArray("countries").objects().mapNotNull {
        NumberCountry(it.str("code") ?: return@mapNotNull null, it.txt("name"), it.optBoolean("numberProvisioningEnabled"))
    }.ifEmpty { listOf(NumberCountry("US", "United States", true)) }

    fun purchaseError(code: Int, error: String?): String = when {
        error?.contains("limit", true) == true -> "You've reached your plan's number limit."
        error?.contains("subscription", true) == true -> "Choose a plan before getting a number."
        code == 409 -> error ?: "That number was just taken. Please pick another."
        code == 0 -> "Can't reach Otodial. Check your connection."
        else -> error ?: "Couldn't get that number. Please try another."
    }
}

/** US area code -> main city/state (ported from frontend/src/utils/areaCodeMapping.js) to search by city or state. */
object AreaCodes {
    data class Entry(val code: String, val city: String, val state: String)
    val all: List<Entry> by lazy { RAW.trim().lines().mapNotNull { l -> l.split('|').takeIf { it.size == 3 }?.let { Entry(it[0], it[1], it[2]) } } }
    private val byCode by lazy { all.associateBy { it.code } }
    fun lookup(code: String?) = code?.let { byCode[it] }
    /** Matches city or state names (or state abbreviations like "TX"); best matches first. */
    fun suggest(text: String, limit: Int = 12): List<Entry> {
        val q = text.trim().lowercase()
        if (q.length < 2 || q.any { it.isDigit() }) return emptyList()
        val abbrState = STATE_ABBR[q.uppercase()]?.lowercase()
        return all.filter { e ->
            val c = e.city.lowercase(); val s = e.state.lowercase()
            c.startsWith(q) || s.startsWith(q) || (q.length >= 4 && (c.contains(q) || s.contains(q))) || (abbrState != null && s == abbrState)
        }.sortedWith(compareBy<Entry> { if (it.city.lowercase().startsWith(q)) 0 else 1 }.thenBy { it.state }.thenBy { it.city }).take(limit)
    }
    private val STATE_ABBR = mapOf("AL" to "Alabama", "AK" to "Alaska", "AZ" to "Arizona", "AR" to "Arkansas", "CA" to "California", "CO" to "Colorado",
        "CT" to "Connecticut", "DE" to "Delaware", "FL" to "Florida", "GA" to "Georgia", "HI" to "Hawaii", "ID" to "Idaho", "IL" to "Illinois", "IN" to "Indiana",
        "IA" to "Iowa", "KS" to "Kansas", "KY" to "Kentucky", "LA" to "Louisiana", "ME" to "Maine", "MD" to "Maryland", "MA" to "Massachusetts", "MI" to "Michigan",
        "MN" to "Minnesota", "MS" to "Mississippi", "MO" to "Missouri", "MT" to "Montana", "NE" to "Nebraska", "NV" to "Nevada", "NH" to "New Hampshire",
        "NJ" to "New Jersey", "NM" to "New Mexico", "NY" to "New York", "NC" to "North Carolina", "ND" to "North Dakota", "OH" to "Ohio", "OK" to "Oklahoma",
        "OR" to "Oregon", "PA" to "Pennsylvania", "RI" to "Rhode Island", "SC" to "South Carolina", "SD" to "South Dakota", "TN" to "Tennessee", "TX" to "Texas",
        "UT" to "Utah", "VT" to "Vermont", "VA" to "Virginia", "WA" to "Washington", "WV" to "West Virginia", "WI" to "Wisconsin", "WY" to "Wyoming", "DC" to "District of Columbia")
    private const val RAW = """
205|Birmingham|Alabama
251|Mobile|Alabama
256|Huntsville|Alabama
334|Montgomery|Alabama
938|Auburn|Alabama
907|Anchorage|Alaska
480|Mesa|Arizona
520|Tucson|Arizona
602|Phoenix|Arizona
623|Glendale|Arizona
928|Flagstaff|Arizona
479|Fort Smith|Arkansas
501|Little Rock|Arkansas
870|Jonesboro|Arkansas
209|Stockton|California
213|Los Angeles|California
310|Beverly Hills|California
323|Los Angeles|California
408|San Jose|California
415|San Francisco|California
424|Los Angeles|California
442|Oceanside|California
510|Oakland|California
530|Sacramento|California
559|Fresno|California
562|Long Beach|California
619|San Diego|California
626|Pasadena|California
628|San Francisco|California
650|Palo Alto|California
657|Anaheim|California
661|Bakersfield|California
669|San Jose|California
707|Santa Rosa|California
714|Anaheim|California
747|Burbank|California
760|Oceanside|California
805|Oxnard|California
818|Burbank|California
831|Salinas|California
858|San Diego|California
909|San Bernardino|California
916|Sacramento|California
925|Concord|California
949|Irvine|California
951|Riverside|California
303|Denver|Colorado
719|Colorado Springs|Colorado
720|Denver|Colorado
970|Fort Collins|Colorado
203|Bridgeport|Connecticut
475|New Haven|Connecticut
860|Hartford|Connecticut
302|Wilmington|Delaware
305|Miami|Florida
321|Orlando|Florida
352|Gainesville|Florida
386|Daytona Beach|Florida
407|Orlando|Florida
561|West Palm Beach|Florida
727|St. Petersburg|Florida
754|Fort Lauderdale|Florida
772|Port St. Lucie|Florida
786|Miami|Florida
813|Tampa|Florida
850|Tallahassee|Florida
863|Lakeland|Florida
904|Jacksonville|Florida
941|Sarasota|Florida
954|Fort Lauderdale|Florida
229|Albany|Georgia
404|Atlanta|Georgia
470|Atlanta|Georgia
478|Macon|Georgia
678|Atlanta|Georgia
706|Columbus|Georgia
762|Augusta|Georgia
770|Atlanta|Georgia
912|Savannah|Georgia
808|Honolulu|Hawaii
208|Boise|Idaho
217|Springfield|Illinois
224|Evanston|Illinois
309|Peoria|Illinois
312|Chicago|Illinois
331|Aurora|Illinois
618|Carbondale|Illinois
630|Aurora|Illinois
708|Cicero|Illinois
773|Chicago|Illinois
779|Rockford|Illinois
815|Rockford|Illinois
847|Evanston|Illinois
872|Chicago|Illinois
219|Gary|Indiana
260|Fort Wayne|Indiana
317|Indianapolis|Indiana
463|Indianapolis|Indiana
574|South Bend|Indiana
765|Muncie|Indiana
812|Evansville|Indiana
319|Cedar Rapids|Iowa
515|Des Moines|Iowa
563|Davenport|Iowa
641|Mason City|Iowa
712|Sioux City|Iowa
316|Wichita|Kansas
620|Hutchinson|Kansas
785|Topeka|Kansas
913|Overland Park|Kansas
270|Bowling Green|Kentucky
364|Owensboro|Kentucky
502|Louisville|Kentucky
606|Ashland|Kentucky
859|Lexington|Kentucky
225|Baton Rouge|Louisiana
318|Shreveport|Louisiana
337|Lafayette|Louisiana
504|New Orleans|Louisiana
985|Hammond|Louisiana
207|Portland|Maine
240|Frederick|Maryland
301|Frederick|Maryland
410|Baltimore|Maryland
443|Baltimore|Maryland
667|Baltimore|Maryland
339|Boston|Massachusetts
351|Lowell|Massachusetts
413|Springfield|Massachusetts
508|Worcester|Massachusetts
617|Boston|Massachusetts
774|Worcester|Massachusetts
781|Lynn|Massachusetts
857|Boston|Massachusetts
978|Lowell|Massachusetts
231|Muskegon|Michigan
248|Troy|Michigan
269|Kalamazoo|Michigan
313|Detroit|Michigan
517|Lansing|Michigan
586|Warren|Michigan
616|Grand Rapids|Michigan
734|Ann Arbor|Michigan
810|Flint|Michigan
906|Marquette|Michigan
947|Troy|Michigan
989|Saginaw|Michigan
218|Duluth|Minnesota
320|St. Cloud|Minnesota
507|Rochester|Minnesota
612|Minneapolis|Minnesota
651|St. Paul|Minnesota
763|Brooklyn Park|Minnesota
952|Bloomington|Minnesota
228|Gulfport|Mississippi
601|Jackson|Mississippi
662|Tupelo|Mississippi
769|Jackson|Mississippi
314|St. Louis|Missouri
417|Springfield|Missouri
573|Columbia|Missouri
660|Sedalia|Missouri
816|Kansas City|Missouri
406|Billings|Montana
308|North Platte|Nebraska
402|Omaha|Nebraska
531|Omaha|Nebraska
702|Las Vegas|Nevada
725|Las Vegas|Nevada
775|Reno|Nevada
603|Manchester|New Hampshire
201|Jersey City|New Jersey
551|Jersey City|New Jersey
609|Trenton|New Jersey
732|New Brunswick|New Jersey
848|New Brunswick|New Jersey
856|Camden|New Jersey
862|Newark|New Jersey
908|Elizabeth|New Jersey
973|Newark|New Jersey
505|Albuquerque|New Mexico
575|Las Cruces|New Mexico
212|New York|New York
315|Syracuse|New York
332|New York|New York
347|Brooklyn|New York
516|Hempstead|New York
518|Albany|New York
585|Rochester|New York
607|Binghamton|New York
631|Huntington|New York
646|New York|New York
716|Buffalo|New York
718|Brooklyn|New York
845|Poughkeepsie|New York
914|Yonkers|New York
917|New York|New York
929|Brooklyn|New York
252|Greenville|North Carolina
336|Greensboro|North Carolina
704|Charlotte|North Carolina
743|Greensboro|North Carolina
828|Asheville|North Carolina
910|Fayetteville|North Carolina
919|Raleigh|North Carolina
980|Charlotte|North Carolina
984|Raleigh|North Carolina
701|Fargo|North Dakota
216|Cleveland|Ohio
220|Zanesville|Ohio
234|Akron|Ohio
330|Akron|Ohio
380|Columbus|Ohio
419|Toledo|Ohio
440|Cleveland|Ohio
513|Cincinnati|Ohio
567|Toledo|Ohio
614|Columbus|Ohio
740|Zanesville|Ohio
937|Dayton|Ohio
405|Oklahoma City|Oklahoma
539|Tulsa|Oklahoma
580|Lawton|Oklahoma
918|Tulsa|Oklahoma
458|Eugene|Oregon
503|Portland|Oregon
541|Eugene|Oregon
971|Portland|Oregon
215|Philadelphia|Pennsylvania
267|Philadelphia|Pennsylvania
272|Scranton|Pennsylvania
412|Pittsburgh|Pennsylvania
445|Philadelphia|Pennsylvania
484|Allentown|Pennsylvania
570|Scranton|Pennsylvania
610|Allentown|Pennsylvania
717|Harrisburg|Pennsylvania
724|Washington|Pennsylvania
814|Erie|Pennsylvania
878|Pittsburgh|Pennsylvania
401|Providence|Rhode Island
803|Columbia|South Carolina
843|Charleston|South Carolina
854|Charleston|South Carolina
864|Greenville|South Carolina
605|Sioux Falls|South Dakota
423|Chattanooga|Tennessee
615|Nashville|Tennessee
629|Nashville|Tennessee
731|Jackson|Tennessee
865|Knoxville|Tennessee
901|Memphis|Tennessee
931|Clarksville|Tennessee
210|San Antonio|Texas
214|Dallas|Texas
254|Killeen|Texas
281|Houston|Texas
325|Abilene|Texas
346|Houston|Texas
361|Corpus Christi|Texas
409|Beaumont|Texas
430|Tyler|Texas
432|Midland|Texas
469|Dallas|Texas
512|Austin|Texas
713|Houston|Texas
726|San Antonio|Texas
737|Austin|Texas
806|Lubbock|Texas
817|Fort Worth|Texas
830|New Braunfels|Texas
832|Houston|Texas
903|Tyler|Texas
915|El Paso|Texas
936|Huntsville|Texas
940|Wichita Falls|Texas
956|Laredo|Texas
972|Dallas|Texas
979|Bryan|Texas
385|Salt Lake City|Utah
435|St. George|Utah
801|Salt Lake City|Utah
802|Burlington|Vermont
276|Bristol|Virginia
434|Lynchburg|Virginia
540|Roanoke|Virginia
571|Arlington|Virginia
703|Arlington|Virginia
757|Norfolk|Virginia
804|Richmond|Virginia
206|Seattle|Washington
253|Tacoma|Washington
360|Olympia|Washington
425|Bellevue|Washington
509|Spokane|Washington
564|Vancouver|Washington
304|Charleston|West Virginia
681|Charleston|West Virginia
262|Kenosha|Wisconsin
414|Milwaukee|Wisconsin
534|Eau Claire|Wisconsin
608|Madison|Wisconsin
715|Eau Claire|Wisconsin
920|Green Bay|Wisconsin
307|Cheyenne|Wyoming
202|Washington|District of Columbia
"""
}
