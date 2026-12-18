// Command catalog-receipt verifies an immutable release asset and both public
// distribution formats before allowing the application release job to pass.
package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/bushixiucai/urmail/internal/services/integration/catalog"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

func verify(root *os.Root, path, id, version, repo, digest, signature string, modern bool) (int64, error) {
	raw, err := root.ReadFile(path)
	if err != nil {
		return 0, err
	}
	sig, err := root.ReadFile(path + ".sig")
	if err != nil {
		return 0, err
	}
	if err = catalog.VerifyIndex(raw, string(sig), plugin.OfficialPublicKeyB64); err != nil {
		return 0, err
	}
	var idx catalog.Index
	if err = json.Unmarshal(raw, &idx); err != nil {
		return 0, err
	}
	if idx.Sequence < 1 || idx.Publisher != plugin.OfficialPublisher || idx.ExpiresAt == nil || !idx.ExpiresAt.After(time.Now()) || (!modern && idx.SchemaVersion != 1) || modern && (idx.SchemaVersion != 2 || len(idx.Themes) != 0) {
		return 0, errors.New("invalid or expired official catalog")
	}
	want := "https://github.com/" + repo + "/releases/download/v" + version + "/" + id + ".urplug"
	count := 0
	for _, item := range idx.Plugins {
		if item.ID != id {
			continue
		}
		for _, rel := range item.Releases {
			if rel.Version != version {
				continue
			}
			if item.SourceRepo != repo || item.Kind != catalog.KindPlugin || item.Publisher != idx.Publisher || rel.Digest != digest || rel.Signature != signature || rel.DownloadURL != want || !rel.Available() || modern && rel.Status != "available" {
				return 0, errors.New("catalog does not match signed asset")
			}
			count++
		}
	}
	if count != 1 {
		return 0, errors.New("expected exactly one matching release")
	}
	return idx.Sequence, nil
}

func run(args []string) error {
	if len(args) != 4 && len(args) != 5 {
		return errors.New("usage: catalog-receipt asset id version owner/repo [catalog-directory]")
	}
	raw, err := os.ReadFile(args[0]) // #nosec G703 G304 -- local CLI argument supplied by the release job
	if err != nil {
		return err
	}
	pkg, err := plugin.UnpackArchive(raw)
	if err != nil {
		return err
	}
	if err = plugin.VerifyArchiveSignature(pkg, plugin.OfficialPublicKeyB64); err != nil {
		return err
	}
	if pkg.Manifest.Publisher != plugin.OfficialPublisher || pkg.Manifest.ID != args[1] || pkg.Manifest.Version != args[2] {
		return errors.New("wrong application identity")
	}
	digest := fmt.Sprintf("sha256:%x", sha256.Sum256(raw))
	if len(args) == 5 {
		root, err := os.OpenRoot(args[4])
		if err != nil {
			return err
		}
		defer func() { _ = root.Close() }()
		var seq int64
		for _, part := range []string{"", "v2"} {
			n, e := verify(root, filepath.Join(part, "index.json"), args[1], args[2], args[3], digest, pkg.Signature, part != "")
			if e != nil {
				return e
			}
			if seq != 0 && n != seq {
				return errors.New("public indexes from different generations")
			}
			seq = n
		}
		log.Print("Verified both catalog signatures and matching sequences")
	}
	fmt.Println(digest)
	return nil
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}
