package main

import (
	"errors"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

// NormURL is the result of normalising a URL (docs/03 · URL normalisation).
type NormURL struct {
	Norm   string // identity key
	Clean  string // reopenable URL, tracking params removed, original param order
	Domain string // lowercased host without leading www.
}

var errNotWeb = errors.New("not an http(s) url")

var trackingParams = map[string]bool{
	"fbclid": true, "gclid": true, "dclid": true, "gbraid": true, "wbraid": true,
	"msclkid": true, "mc_cid": true, "mc_eid": true, "_ga": true, "_gl": true,
	"igshid": true, "yclid": true, "ref_src": true, "spm": true, "_hsenc": true,
	"_hsmi": true, "mkt_tok": true, "oly_enc_id": true, "oly_anon_id": true,
	"vero_id": true, "rb_clickid": true, "s_cid": true,
	"xpis": true, "atlorigin": true, "additional_analytics": true, "search_id": true, "atl_f": true, "rovojourneyid": true, // Atlassian link tracking (E05b)
}

func isTrackingParam(k string) bool {
	k = strings.ToLower(k)
	return strings.HasPrefix(k, "utm_") || trackingParams[k]
}

func normalizeURL(raw string) (NormURL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return NormURL{}, err
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return NormURL{}, errNotWeb
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return NormURL{}, errNotWeb
	}
	port := u.Port()
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	hostPort := host
	if port != "" {
		hostPort = host + ":" + port
	}
	if strings.Contains(host, ":") { // IPv6 literal
		hostPort = "[" + host + "]"
		if port != "" {
			hostPort += ":" + port
		}
	}
	domain := strings.TrimPrefix(host, "www.")
	normHostPort := strings.Replace(hostPort, host, domain, 1)

	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	normPath := path
	if len(normPath) > 1 {
		normPath = strings.TrimRight(normPath, "/")
		if normPath == "" {
			normPath = "/"
		}
	}

	// Confluence Cloud puts the page title in the address, so a renamed page
	// would otherwise become a second page. The page ID is the identity (E05b).
	if m := confluencePagePath.FindStringSubmatch(normPath); m != nil {
		normPath = m[1]
	}

	// Query: drop tracking params, keep original order for Clean, sorted for Norm.
	var kept []string
	if u.RawQuery != "" {
		for _, part := range strings.Split(u.RawQuery, "&") {
			if part == "" {
				continue
			}
			k := part
			if i := strings.IndexByte(part, '='); i >= 0 {
				k = part[:i]
			}
			if dk, err := url.QueryUnescape(k); err == nil {
				k = dk
			}
			if isTrackingParam(k) {
				continue
			}
			kept = append(kept, part)
		}
	}
	cleanQ := strings.Join(kept, "&")
	sorted := append([]string(nil), kept...)
	sort.Strings(sorted)
	normQ := strings.Join(sorted, "&")

	frag := u.EscapedFragment()
	if !(strings.HasPrefix(frag, "/") || strings.HasPrefix(frag, "!")) {
		frag = ""
	}

	build := func(hp, p, q string) string {
		s := scheme + "://" + hp + p
		if q != "" {
			s += "?" + q
		}
		if frag != "" {
			s += "#" + frag
		}
		return s
	}
	return NormURL{
		Norm:   build(normHostPort, normPath, normQ),
		Clean:  build(hostPort, path, cleanQ),
		Domain: domain,
	}, nil
}

var confluencePagePath = regexp.MustCompile(`^(/wiki/spaces/[^/]+/pages/[0-9]+)(/[^/]*)?$`)

// stripURL returns origin+path with no query or fragment (used for flagged pages).
func stripURL(raw string) (stripped, domain string, err error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", "", err
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", "", errNotWeb
	}
	host := strings.ToLower(u.Host)
	p := u.EscapedPath()
	if p == "" {
		p = "/"
	}
	return scheme + "://" + host + p, strings.TrimPrefix(strings.ToLower(u.Hostname()), "www."), nil
}

// domainMatches reports whether domain equals key or is a subdomain of it.
func domainMatches(domain, key string) bool {
	key = strings.TrimPrefix(strings.ToLower(key), "www.")
	return domain == key || strings.HasSuffix(domain, "."+key)
}

var searchHosts = []string{
	"google.", "bing.com", "duckduckgo.com", "search.brave.com", "ecosia.org",
	"search.yahoo.com", "startpage.com", "kagi.com",
}

func isSearchPage(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	q := u.Query()
	if q.Get("q") == "" && q.Get("p") == "" {
		return false
	}
	for _, h := range searchHosts {
		if strings.HasPrefix(host, h) || host == h || strings.HasSuffix(host, "."+h) {
			return true
		}
	}
	return false
}
