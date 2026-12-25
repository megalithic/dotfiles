// Admits the one host name the launcher read at start (ROAM_HOST_ADDRESS, `<host>:<port>` as a browser sends it in
// `Host`), so the Pi answers there from its first start, before anyone is signed in to add it under Settings → Public
// address. It is also the Pi's public address, so "Sign in another device" makes links that open there. Without the
// variable the plugin adds nothing and the Pi answers on loopback only. Sign-in is untouched: this only passes
// Pi's Host check (its guard against DNS rebinding), the same thing a name typed into Public address does.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http, PublicAddresses } from "@earendil-works/pi-roam/v1/server";
import { addressPlugin } from "./plugin.ts";

/** A host name with a port, lowercase, as Pi's own Public address accepts it. */
const ADDRESS = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+:[0-9]{1,5}$/;

export default defineFacet((host) => {
	const address = process.env.ROAM_HOST_ADDRESS ?? "";
	if (address === "") return;
	if (!ADDRESS.test(address)) throw new Error("roam-host.address: ROAM_HOST_ADDRESS is no <host>:<port>");
	contribute(host, addressPlugin.id("admission"), (self) => {
		self.contribute(Http, { hosts: [address] });
		self.contribute(PublicAddresses, { kind: "host", origin: `https://${address}` });
	});
});
