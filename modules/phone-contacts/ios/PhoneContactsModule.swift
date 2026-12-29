import Contacts
import ContactsUI
import ExpoModulesCore

public class PhoneContactsModule: Module {
  private var selection: Selection?

  public func definition() -> ModuleDefinition {
    Name("PhoneContacts")

    Function("isSupported") { true }

    AsyncFunction("pick") { (promise: Promise) in
      guard self.selection == nil,
        let presenter = self.appContext?.utilities?.currentViewController(),
        presenter.presentedViewController == nil, presenter.view.window != nil
      else {
        promise.reject("ERR_PICKER_UNAVAILABLE", "Contact picker unavailable")
        return
      }

      let picker = CNContactPickerViewController()
      let selection = Selection { [weak self] results in
        self?.selection = nil
        promise.resolve(results)
      }
      self.selection = selection
      picker.delegate = selection
      picker.displayedPropertyKeys = [
        CNContactPhoneNumbersKey, CNContactEmailAddressesKey, CNContactPostalAddressesKey,
      ]
      picker.presentationController?.delegate = selection
      presenter.present(picker, animated: true)
    }.runOnQueue(.main)
  }
}

// CNContactPickerViewController supplies snapshots. Never fetch from CNContactStore.
private final class Selection: NSObject, CNContactPickerDelegate, UIAdaptivePresentationControllerDelegate {
  private var completion: (([[String: Any]]) -> Void)?

  init(_ completion: @escaping ([[String: Any]]) -> Void) {
    self.completion = completion
  }

  func contactPicker(_ picker: CNContactPickerViewController, didSelect contacts: [CNContact]) {
    finish(picker, contacts.map(Self.fields))
  }

  func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
    finish(picker, [])
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finish(presentationController.presentedViewController, [])
  }

  private func finish(_ picker: UIViewController, _ results: [[String: Any]]) {
    guard let completion else { return }
    self.completion = nil
    // The review sheet needs the presenter back before JS opens it.
    if picker.presentingViewController != nil {
      picker.dismiss(animated: true) { completion(results) }
    } else {
      completion(results)
    }
  }

  private static func fields(_ contact: CNContact) -> [String: Any] {
    let nameKeys = CNContactFormatter.descriptorForRequiredKeys(for: .fullName)
    let name = contact.areKeysAvailable([nameKeys])
      ? CNContactFormatter.string(from: contact, style: .fullName) : nil
    let organization = contact.isKeyAvailable(CNContactOrganizationNameKey)
      ? contact.organizationName : ""
    let phones = contact.isKeyAvailable(CNContactPhoneNumbersKey)
      ? contact.phoneNumbers.map { $0.value.stringValue } : []
    let emails = contact.isKeyAvailable(CNContactEmailAddressesKey)
      ? contact.emailAddresses.map { $0.value as String } : []
    let addresses = contact.isKeyAvailable(CNContactPostalAddressesKey)
      ? contact.postalAddresses.map { item in
        let value = item.value
        return [
          "line1": value.street, "city": value.city, "state": value.state,
          "zip": value.postalCode, "country": value.country,
        ]
      } : []
    return ["name": name ?? organization, "phones": phones, "emails": emails, "addresses": addresses]
  }
}
