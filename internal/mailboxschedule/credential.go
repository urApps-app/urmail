package mailboxschedule

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/mailboxsend"
)

// A NUL cannot appear in the legacy IMAP LOGIN credential. The encrypted
// envelope freezes the selected identity at scheduling, including Bcc which
// can never be reconstructed from the SMTP bytes. No plaintext metadata is
// added to the scheduling table or exposed through its API.
const (
	identityMarker = "\x00urmail-scheduled-identity-v1\x00"
	masterMarker   = "\x00urmail-scheduled-master-v1\x00"
)

type scheduledCredential struct {
	Grant     *WebGrant
	Password  string
	UseMaster bool
	Identity  mailbox.DeliveryIdentity
}

// SealMasterCredential freezes sender defaults for passwordless Dovecot master-user
// scheduled delivery (used on OAuth 2.1 member requests without sealing a plaintext password).
func SealMasterCredential(box interface{ EncryptString(string) (string, error) }, identity mailbox.DeliveryIdentity) (string, error) {
	if identity.AutoBcc == "" && identity.ReplyTo == "" {
		return mailboxsend.Seal(box, masterMarker)
	}
	b, err := json.Marshal(identity)
	if err != nil {
		return "", err
	}
	return mailboxsend.Seal(box, masterMarker+"\x00"+string(b))
}

// SealCredential freezes the sender defaults with the scheduled SMTP credential.
func SealCredential(box interface{ EncryptString(string) (string, error) }, password string, identity mailbox.DeliveryIdentity) (string, error) {
	if identity.AutoBcc == "" && identity.ReplyTo == "" {
		return mailboxsend.Seal(box, password)
	}
	b, err := json.Marshal(identity)
	if err != nil {
		return "", err
	}
	return mailboxsend.Seal(box, identityMarker+password+"\x00"+string(b))
}

func openCredential(box SecretBox, sealed string) (scheduledCredential, error) {
	plain, err := box.DecryptString(sealed)
	if err != nil {
		return scheduledCredential{}, err
	}
	if raw, ok := strings.CutPrefix(plain, webMarker); ok {
		var grant WebGrant
		if err = json.Unmarshal([]byte(raw), &grant); err != nil {
			return scheduledCredential{}, err
		}
		return scheduledCredential{Identity: grant.Identity, Grant: &grant}, nil
	}
	if plain == masterMarker {
		return scheduledCredential{UseMaster: true}, nil
	}
	if rest, ok := strings.CutPrefix(plain, masterMarker+"\x00"); ok {
		var identity mailbox.DeliveryIdentity
		if json.Unmarshal([]byte(rest), &identity) != nil || identity.Address == "" || identity.Header == "" {
			return scheduledCredential{}, errors.New("invalid sealed master schedule identity")
		}
		return scheduledCredential{UseMaster: true, Identity: identity}, nil
	}
	body, ok := strings.CutPrefix(plain, identityMarker)
	if !ok {
		return scheduledCredential{Password: plain}, nil
	}
	// JSON strings escape NUL, so the last separator always marks the identity.
	idx := strings.LastIndexByte(body, 0)
	var identity mailbox.DeliveryIdentity
	if idx < 1 || json.Unmarshal([]byte(body[idx+1:]), &identity) != nil || identity.Address == "" || identity.Header == "" {
		return scheduledCredential{}, errors.New("invalid sealed schedule identity")
	}
	return scheduledCredential{Password: body[:idx], Identity: identity}, nil
}
