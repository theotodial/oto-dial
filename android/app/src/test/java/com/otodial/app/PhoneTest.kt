package com.otodial.app

import com.otodial.app.data.Phone
import org.junit.Assert.*
import org.junit.Test

class PhoneTest {
    @Test fun e164_formats() {
        assertEquals("+14155550100", Phone.e164("(415) 555-0100"))
        assertEquals("+14155550100", Phone.e164("1 415 555 0100"))
        assertEquals("+14155550100", Phone.e164("+1 415-555-0100"))
        assertEquals("+14155550100", Phone.e164("0014155550100"))
        assertEquals("+14155550100", Phone.e164("  415.555.0100 "))
    }
    @Test fun e164_rejects() {
        assertNull(Phone.e164("*72"))
        assertNull(Phone.e164("1234#"))
        assertNull(Phone.e164("555-0100"))
        assertNull(Phone.e164(""))
        assertNull(Phone.e164(null))
        assertNull(Phone.e164("+44 20 7946 0958")) // FreeSWITCH route is +1 only
    }
    @Test fun valid_nanp_rules() {
        assertTrue(Phone.valid("4155550100"))
        assertFalse(Phone.valid("1155550100")) // area code can't start with 1
        assertFalse(Phone.valid("4151550100")) // exchange can't start with 1
        assertFalse(Phone.valid("415555"))
    }
    @Test fun key_matches_across_formats() {
        assertEquals(Phone.key("+1 (415) 555-0100"), Phone.key("4155550100"))
        assertEquals("4155550100", Phone.key("0014155550100"))
    }
    @Test fun pretty_and_as_you_type() {
        assertEquals("(415) 555-0100", Phone.pretty("+14155550100"))
        assertEquals("Unknown", Phone.pretty(null))
        assertEquals("anonymous", Phone.pretty("anonymous"))
        assertEquals("(415) 55", Phone.asYouType("41555"))
        assertEquals("1 (415) 555-0100", Phone.asYouType("14155550100"))
        assertEquals("*72", Phone.asYouType("*72"))
    }
}
