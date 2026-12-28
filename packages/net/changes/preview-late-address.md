- **Fixed:** new windows of a preview page that showed the host's page now reach the program: a `target="_blank"` link or
  form whose handler changes the address (`onclick="this.href = …"`, `action` in `onsubmit`), and a link or a form in a
  window or frame the page makes blank and writes into (`open('').document.write('<form …>')`).
- **Fixed:** a bare `open(url, '_self')` in a blank frame that a preview page writes into sends that frame, not the page.
