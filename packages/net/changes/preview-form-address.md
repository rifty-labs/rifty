- **Fixed:** a form of a preview page sent to a new window by a button with an empty `formaction` reaches the program: it
  goes to the page's own address, not to the form's `action`.
- **Fixed:** closing a dialog by its form (`method="dialog"`, `formmethod="dialog"`) in the preview no longer makes the
  host's next page at the same address, for ten seconds, show the program's.
