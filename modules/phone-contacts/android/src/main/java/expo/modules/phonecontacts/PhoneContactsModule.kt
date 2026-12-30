package expo.modules.phonecontacts

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.StructuredPostal
import android.provider.ContactsContract.Contacts
import android.provider.ContactsContract.Data
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

private const val REQUEST_CODE = 0x5743

// ContactsPickerSessionContract, introduced in API 37. Keep compiling on SDK 36.
private fun picker(context: Context): Intent? {
  if (Build.VERSION.SDK_INT >= 37) {
    val session = Intent("android.provider.action.PICK_CONTACTS").apply {
      putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      putStringArrayListExtra(
        "android.provider.extra.PICK_CONTACTS_REQUESTED_DATA_FIELDS",
        arrayListOf(Phone.CONTENT_ITEM_TYPE, Email.CONTENT_ITEM_TYPE, StructuredPostal.CONTENT_ITEM_TYPE)
      )
    }
    if (session.resolveActivity(context.packageManager) != null) return session
  }
  return Intent(Intent.ACTION_PICK).setDataAndType(Contacts.CONTENT_URI, Contacts.CONTENT_TYPE)
    .takeIf { it.resolveActivity(context.packageManager) != null }
}

private enum class Field(val type: String, val mime: String) {
  phone(Phone.CONTENT_TYPE, Phone.CONTENT_ITEM_TYPE),
  email(Email.CONTENT_TYPE, Email.CONTENT_ITEM_TYPE),
  address(StructuredPostal.CONTENT_TYPE, StructuredPostal.CONTENT_ITEM_TYPE);

  fun intent(context: Context) = Intent(Intent.ACTION_PICK).setType(type)
    .takeIf { it.resolveActivity(context.packageManager) != null }
}

private class Request(val promise: Promise, val field: Field?)

class PhoneContactsModule : Module() {
  private var pending: Request? = null

  private fun launchPicker(promise: Promise, field: Field? = null) {
    val activity = appContext.currentActivity
    val intent = activity?.let { if (field == null) picker(it) else field.intent(it) }
    if (pending != null || activity == null || intent == null) {
      promise.reject("ERR_PICKER_UNAVAILABLE", "Contact picker unavailable", null)
      return
    }
    pending = Request(promise, field)
    try {
      activity.startActivityForResult(intent, REQUEST_CODE)
    } catch (_: Exception) {
      pending = null
      promise.reject("ERR_PICKER_UNAVAILABLE", "Contact picker unavailable", null)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("PhoneContacts")

    Function("isSupported") {
      appContext.reactContext?.let { picker(it) } != null
    }

    AsyncFunction("pick") { promise: Promise ->
      launchPicker(promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pickField") { field: String, promise: Promise ->
      launchPicker(promise, Field.valueOf(field))
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { activity, result ->
      if (result.requestCode != REQUEST_CODE) return@OnActivityResult
      val request = pending ?: return@OnActivityResult
      val promise = request.promise
      pending = null
      if (result.resultCode != Activity.RESULT_OK) {
        promise.resolve(emptyList<Any>())
        return@OnActivityResult
      }
      val uri = result.data?.data
      val resolver = activity.contentResolver
      appContext.backgroundCoroutineScope.launch(Dispatchers.IO) {
        try {
          val fields = Field.values().filter { it.intent(activity) != null }.map { it.name }
          promise.resolve(readSelection(resolver, requireNotNull(uri), request.field, fields))
        } catch (_: Exception) {
          promise.reject("ERR_PICKER_READ", "Cannot read selection", null)
        }
      }
    }
  }
}

private class Selection(val name: String) {
  val phones = mutableListOf<String>()
  val emails = mutableListOf<String>()
  val addresses = mutableListOf<Map<String, String>>()
  fun fields() = mapOf("name" to name, "phones" to phones, "emails" to emails, "addresses" to addresses)
}

// Read only the URI the system granted. Legacy ACTION_PICK shares either a
// contact name or a single explicitly picked value, never its sibling rows.
private fun readSelection(
  resolver: ContentResolver, uri: Uri, field: Field?, availableFields: List<String>
): List<Map<String, Any>> {
  require(uri.scheme == ContentResolver.SCHEME_CONTENT)
  val session = uri.authority == "com.android.contacts.picker.sessions"
  if (!session) {
    require(uri.authority == ContactsContract.AUTHORITY)
    val path = uri.pathSegments
    if (field == null) {
      require(path.firstOrNull() == "contacts")
      require((path.size == 2 && path[1].toLongOrNull() != null) ||
        (path.size in 3..4 && path[1] == "lookup"))
      val columns = arrayOf(Contacts._ID, Contacts.DISPLAY_NAME_PRIMARY)
      requireNotNull(resolver.query(uri, columns, null, null, null)).use {
        require(it.moveToFirst())
        val contact = Selection(it.getString(1).orEmpty())
        return listOf(contact.fields() + mapOf(
          "selectionId" to it.getString(0), "pickableFields" to availableFields
        ))
      }
    }
    require(path.firstOrNull() == "data" && path.last().toLongOrNull() != null)
  }
  val selected = linkedMapOf<String, Selection>()
  val keyColumn = if (session) Contacts.LOOKUP_KEY else Data.CONTACT_ID
  val columns = arrayOf(keyColumn, Contacts.DISPLAY_NAME_PRIMARY, Data.MIMETYPE,
    Data.DATA1, StructuredPostal.STREET, StructuredPostal.CITY, StructuredPostal.REGION,
    StructuredPostal.POSTCODE, StructuredPostal.COUNTRY)
  resolver.query(uri, columns, null, null, null)?.use { cursor ->
    fun value(column: String) = cursor.getString(cursor.getColumnIndexOrThrow(column)).orEmpty()
    while (cursor.moveToNext()) {
      val key = value(keyColumn)
      require(key.isNotBlank())
      val person = selected.getOrPut(key) { Selection(value(Contacts.DISPLAY_NAME_PRIMARY)) }
      val mime = value(Data.MIMETYPE)
      require(field == null || mime == field.mime)
      when (mime) {
        Phone.CONTENT_ITEM_TYPE -> person.phones.add(value(Phone.NUMBER))
        Email.CONTENT_ITEM_TYPE -> person.emails.add(value(Email.ADDRESS))
        StructuredPostal.CONTENT_ITEM_TYPE -> {
          val address = mapOf(
            "line1" to value(StructuredPostal.STREET), "city" to value(StructuredPostal.CITY),
            "state" to value(StructuredPostal.REGION), "zip" to value(StructuredPostal.POSTCODE),
            "country" to value(StructuredPostal.COUNTRY)
          )
          person.addresses.add(if (address.values.all { it.isBlank() })
            address + ("line1" to value(StructuredPostal.FORMATTED_ADDRESS)) else address)
        }
      }
    }
  }
  require(selected.isNotEmpty())
  return selected.map { (key, person) ->
    if (session) person.fields() else person.fields() + ("selectionId" to key)
  }
}
