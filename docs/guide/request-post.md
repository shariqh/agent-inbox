# request-post

The request-post agent sends a request for a post to a publishing service, which files it for your approval.

## Turn it on

1. Open **Agent cards** and find request-post under **Marketplace**.
2. Press **Set up**.
3. Enter the service’s address in **Service address**. Press **Choose file…** and pick the file that holds the token the service gave this Mac.
4. Press **Check**, read what the page says it will do, then press **Turn on**.

## Use it

1. Ask a chat to request a post, and say what it should be about.
2. The chat sends the request to the service. The service checks it and files one request for it.
3. Ask the chat for the status when you want to know how it is going. Nothing is published without your approval.

## What you should see

A request-post card under Yours. Its page shows where the service is, and Run history lists each request sent.

## If something’s off

- Set up says it needs an address and a token. Fill in both.
- The card says Unreachable and mentions a refused device. The service did not accept this Mac’s token. Ask for a new one and set it up again.
- The address is not accepted. Use the private address the service’s owner gave you. A public address is refused.
- Calls fail while this Mac is on a Tailscale network shared with others. That is by design, so switch back to the network the service is on.
