package com.leviwilkerson.witnesswork.wear

import com.leviwilkerson.witnesswork.watchprotocol.WatchOrigin
import com.leviwilkerson.witnesswork.watchprotocol.WatchReply
import com.leviwilkerson.witnesswork.watchprotocol.WatchRequest
import com.leviwilkerson.witnesswork.watchprotocol.WatchTimerAction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class WatchModelTest {
  private val timerRequest =
    WatchRequest(kind = WatchRequest.Kind.TIMER, timerAction = WatchTimerAction.START, origin = WatchOrigin.APP)

  @Before
  fun setUp() {
    WatchModel.alertKey.value = null
  }

  @Test
  fun `sendRequired returns the reply on success`() = runBlocking {
    val expected = WatchReply(WatchReply.Status.ACCEPTED, reason = null, context = null)
    val actual = WatchModel.sendRequired(timerRequest) { expected }
    assertSame(expected, actual)
  }

  @Test
  fun `sendRequired rethrows CancellationException instead of reporting PHONE_UNREACHABLE`() {
    val cancellation = CancellationException("scope cancelled")
    val thrown =
      assertThrows(CancellationException::class.java) {
        runBlocking { WatchModel.sendRequired(timerRequest) { throw cancellation } }
      }
    assertSame(cancellation, thrown)
  }

  @Test
  fun `sendRequired maps transport failures to PHONE_UNREACHABLE`() {
    val thrown =
      assertThrows(ServiceActionException::class.java) {
        runBlocking { WatchModel.sendRequired(timerRequest) { throw IllegalStateException("No phone") } }
      }
    assertEquals(ServiceActionError.PHONE_UNREACHABLE, thrown.error)
  }

  @Test
  fun `show ignores CancellationException and surfaces real errors`() {
    WatchModel.show(CancellationException("dismissed"))
    assertNull(WatchModel.alertKey.value)

    WatchModel.show(ServiceActionException(ServiceActionError.PHONE_UNREACHABLE))
    assertEquals(ServiceActionError.PHONE_UNREACHABLE.key, WatchModel.alertKey.value)
  }
}
