package main

import (
	"sort"
	"strings"
	"unicode"
)

var stopwords = func() map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(`a about above after again against all also am an and any are aren't as at be
because been before being below between both but by can can't cannot could couldn't did didn't do does doesn't
doing don't down during each few for from further get got had hadn't has hasn't have haven't having he her here
hers herself him himself his how however i if in into is isn't it it's its itself just let me more most much
must my myself new no nor not now of off on once one only or other our ours ourselves out over own per same
she should shouldn't since so some such than that that's the their theirs them themselves then there these they
this those through to too under until up upon us use used using very via was wasn't way we were weren't what
when where which while who whom why will with within without won't would wouldn't yes yet you your yours
yourself yourselves http https www com html click here more read sign log menu home skip content main page
privacy cookies cookie terms policy rights reserved copyright search share print email`) {
		m[w] = true
	}
	return m
}()

func tokenize(s string) []string {
	var out []string
	var b strings.Builder
	flush := func() {
		if b.Len() > 0 {
			out = append(out, b.String())
			b.Reset()
		}
	}
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '\'' {
			b.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	return out
}

func isKeyword(t string) bool {
	t = strings.Trim(t, "'")
	if len([]rune(t)) < 3 || len(t) > 40 || stopwords[t] {
		return false
	}
	for _, r := range t {
		if unicode.IsLetter(r) {
			return true
		}
	}
	return false // all digits
}

// computeKeywords returns the top n terms, title terms weighted x3.
func computeKeywords(title, text string, n int) string {
	counts := map[string]int{}
	for _, t := range tokenize(text) {
		if t = strings.Trim(t, "'"); isKeyword(t) {
			counts[t]++
		}
	}
	for _, t := range tokenize(title) {
		if t = strings.Trim(t, "'"); isKeyword(t) {
			counts[t] += 3
		}
	}
	type kv struct {
		k string
		v int
	}
	var all []kv
	for k, v := range counts {
		all = append(all, kv{k, v})
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].v != all[j].v {
			return all[i].v > all[j].v
		}
		return all[i].k < all[j].k
	})
	var top []string
	for i := 0; i < len(all) && i < n; i++ {
		top = append(top, all[i].k)
	}
	return strings.Join(top, " ")
}
