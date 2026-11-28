package main

import (
	"net/url"
	"strings"
)

// Redirect and sign-in hops (docs/05 R05): pages the browser passes through
// on the way somewhere else. They land in browser history, but they're gone
// before a content script can run, so the daily missed-capture check skips them.

// Hosts whose pages only ever redirect.
var hopHostSuffixes = []string{
	".safelinks.protection.outlook.com", // Outlook / Teams Safe Links
}

// Exact host + path fragment.
var hopHostPaths = []struct{ host, path string }{
	{"teams.public.onecdn.static.microsoft", "atp-safelinks"}, // Teams Safe Links page
}

// A sign-in hop: a sign-in style path that carries a "where to go next" parameter.
var hopPathWords = []string{"login", "logon", "signin", "sign-in", "sign_in", "sso", "oauth", "authorize", "saml"}
var hopReturnParams = map[string]bool{
	"returnurl": true, "returnurloverride": true, "return_to": true, "returnto": true,
	"redirect": true, "redirect_uri": true, "redirect_url": true, "redirecturl": true,
	"relaystate": true, "samlrequest": true, "continue": true, "next": true,
}

func isRedirectHop(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	path := strings.ToLower(u.Path)
	for _, s := range hopHostSuffixes {
		if strings.HasSuffix(host, s) {
			return true
		}
	}
	for _, hp := range hopHostPaths {
		if host == hp.host && strings.Contains(path, hp.path) {
			return true
		}
	}
	signIn := false
	for _, w := range hopPathWords {
		if strings.Contains(path, w) {
			signIn = true
			break
		}
	}
	if !signIn {
		return false
	}
	for k := range u.Query() {
		if hopReturnParams[strings.ToLower(k)] {
			return true
		}
	}
	return false
}
