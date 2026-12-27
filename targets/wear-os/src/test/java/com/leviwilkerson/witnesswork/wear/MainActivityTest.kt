package com.leviwilkerson.witnesswork.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MainActivityTest {
  @Test
  fun `parses HOME route so singleTask new intents return to home`() {
    assertEquals(
      MainActivity.Launch(MainActivity.Route.HOME, null),
      MainActivity.launchFor(MainActivity.Route.HOME.name, null),
    )
  }

  @Test
  fun `parses ADD_TIME and UP_NEXT routes with optional item id`() {
    assertEquals(
      MainActivity.Launch(MainActivity.Route.ADD_TIME, null),
      MainActivity.launchFor(MainActivity.Route.ADD_TIME.name, null),
    )
    assertEquals(
      MainActivity.Launch(MainActivity.Route.UP_NEXT, "plan-42"),
      MainActivity.launchFor(MainActivity.Route.UP_NEXT.name, "plan-42"),
    )
  }

  @Test
  fun `ignores missing or unknown route extras`() {
    assertNull(MainActivity.launchFor(null, null))
    assertNull(MainActivity.launchFor("UNKNOWN", "plan-42"))
  }
}
