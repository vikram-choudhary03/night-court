# Sample case: python:S5332 in src/streamlink/validate/_validators.py

## Issue
~~~~json
{
  "id": "case-AaKYj7Smf69cmf-_Z1yG",
  "sonarIssueKey": "AaKYj7Smf69cmf-_Z1yG",
  "rule": "python:S5332",
  "severity": "LOW",
  "file": "src/streamlink/validate/_validators.py",
  "line": 535,
  "message": "Using HTTP protocol is insecure. Use HTTPS instead.",
  "tags": [
    "cryptography",
    "cwe",
    "former-hotspot"
  ],
  "status": "open"
}
~~~~
## Case file (investigator)
~~~~json
{
  "caseId": "case-AaKYj7Smf69cmf-_Z1yG",
  "flaggedCode": {
    "file": "src/streamlink/validate/_validators.py",
    "startLine": 530,
    "endLine": 540,
    "snippet": "    :raise ValidationError: If the input is not an :class:`lxml.etree.Element`\n    :raise ValidationError: On XPath evaluation error\n    \"\"\"\n\n    namespaces = dict(namespaces) if namespaces else {}\n    namespaces.setdefault(\"re\", \"http://exslt.org/regular-expressions\")\n\n    def transform_xpath(value):\n        validate(iselement, value)\n        try:\n            result = value.xpath("
  },
  "enclosingFunction": "validator_xml_xpath",
  "callers": [
    {
      "file": "src/streamlink/plugins/blazetv.py",
      "startLine": 35,
      "endLine": 35,
      "snippet": "                validate.xml_xpath(\".//*[@data-type='live'][re:test(@data-uvid,'^[0-9]+$')][1]\"),"
    },
    {
      "file": "src/streamlink/plugins/deutschewelle.py",
      "startLine": 54,
      "endLine": 54,
      "snippet": "                    validate.xml_xpath(\".//video[../@data-channel-id=$channel][1]\", channel=channel),"
    },
    {
      "file": "src/streamlink/plugins/htv.py",
      "startLine": 29,
      "endLine": 29,
      "snippet": "                validate.xml_xpath(\".//*[contains(@class,'channel-list')]//a[@data-id][@data-code]\"),"
    },
    {
      "file": "src/streamlink/plugins/nasaplus.py",
      "startLine": 24,
      "endLine": 24,
      "snippet": "                validate.xml_xpath(\".//video[@id='main-video'][1]\"),"
    },
    {
      "file": "src/streamlink/plugins/sport1.py",
      "startLine": 22,
      "endLine": 22,
      "snippet": "        validate.xml_xpath(\".//div[@id='sport1-video-player'][1]\"),"
    },
    {
      "file": "src/streamlink/plugins/tvazteca.py",
      "startLine": 138,
      "endLine": 138,
      "snippet": "        validate.xml_xpath("
    },
    {
      "file": "src/streamlink/plugins/youtube.py",
      "startLine": 125,
      "endLine": 125,
      "snippet": "                    validate.xml_xpath(\".//form[@action='https://consent.youtube.com/save']\"),"
    }
  ],
  "dataSources": [
    "hardcoded constant namespace URI string"
  ],
  "codeContext": "production",
  "ruleDescription": "Clear-text protocols should not be used. The following code uses a clear-text protocol or disables encryption for a network connection, leaving transmitted data exposed to\ninterception.\nNoncompliant code example\nurl = \"http://sonar.com\" # Noncompliant\nurl = \"ftp://anonymous@sonar.com\" # Noncompliant\nurl = \"telnet://anonymous@sonar.com\" # Noncompliant\nimport telnetlib\ncnx = telnetlib.Telnet(\"telnet.sonar.com\") # Noncompliant\nimport ftplib\ncnx = ftplib.FTP(\"ftp.sonar.com\") # Noncompliant\nimport smtplib\nsmtp = smtplib.SMTP(\"smtp.sonar.com\", port=587) # Noncompliant\nCompliant solution\nurl = \"https://sonar.com\"\nurl = \"sftp://anonymous@sonar.com\"\nurl = \"ssh://anonymous@sonar.com\"\nimport ftplib\ncnx = ftplib.FTP_TLS(\"ftp.sonar.com\")\nimport smtplib\nsmtp = smtplib.SMTP(\"smtp.sonar.com\", port=587)\nsmtp.starttls(context=context)\nsmtp_ssl = smtplib.SMTP_SSL(\"smtp.sonar.com\", port=465)\nThe following code uses a clear-text protocol or disables encryption for a network connection, leaving transmitted data exposed to\ninterception.\nNoncompliant code example\nFor aws_cdk.aws_kinesis.CfnStream :\nfrom aws_cdk import (\naws_kinesis as kinesis,\n)\nkinesis.CfnStream( # Noncompliant: encryption is disabled by default for CfnStreams\nself,\n\"example-cfnstream-implicit\",\nshard_count=1\n)\nkinesis.CfnStream(self,\n\"example-cfnstream-explicit\",\nshard_count=1,\nstream_encryption=None # Noncompliant\n)\nFor aws_cdk.aws_kinesis.Stream :\nfrom aws_cdk import (\naws_kinesis as kinesis,\n)\nstream = kinesis.Stream(self,\n\"example-stream\",\nshard_count=1,\nencryption=kinesis.StreamEncryption.UNENCRYPTED # Noncompliant\n)\nCompliant solution\nfrom aws_cdk import (\naws_kinesis as kinesis,\n)\nkinesis.CfnStream(\nself,\n\"example-cfnstream-explicit\",\nshard_count=1,\nstream_encryption=kinesis.CfnStream.StreamEncryptionProperty(\nencryption_type=\"KMS\",\nkey_id=\"alias/aws/kinesis\"\n)\n)\nfrom aws_cdk import (\naws_kinesis as kinesis,\naws_kms as kms\n)\nstream = kinesis.Stream( # Encryption is enabled by default for Streams\nself,\n\"example-stream\",\nshard_count=1\n)\nstream = kinesis.Stream(\nself,\n\"example-stream-managed\",\nshard_count=1,\nencryption=kinesis.StreamEncryption.MANAGED\n)\nExceptions\nNo issue is reported for the following cases:\nURLs whose host resolves only within a private runtime environment and is not reachable from the public internet (including loopback and cloud\nmetadata hosts)\nWell-known namespace URI authorities used in in XML, JSON-LD, RDF, or similar formats (for example, www.w3.org ,\nschemas.android.com , schema.org ).\nIANA-reserved documentation and test domains like example.com , example.net , example.org (RFC 6761). These\nare almost always placeholders in source code, not real connection targets.\nDocumentation\nAWS Documentation - Listeners for\nyour Application Load Balancers\nAWS Documentation - Stream Encryption\nArticles & blog posts\nGoogle - Moving towards more secure web\nMozilla - Deprecating non secure http\nStandards\nOWASP - Top 10 2017 Category A3 - Sensitive Data\nExposure\nOWASP - Top 10 2021 Category A2 - Cryptographic Failures\nCWE - CWE-200 - Exposure of Sensitive Information to an Unauthorized Actor\nCWE - CWE-319 - Cleartext Transmission of Sensitive Information\nSTIG Viewer - Application Security and\nDevelopment: V-222397 - The application must implement cryptographic mechanisms to protect the integrity of remote access sessions.\nSTIG Viewer - Application Security and\nDevelopment: V-222534 - Service-Oriented Applications handling non-releasable data must authenticate endpoint devices via mutual SSL/TLS.\nSTIG Viewer - Application Security and\nDevelopment: V-222562 - Applications used for non-local maintenance must implement cryptographic mechanisms to protect the integrity of\nmaintenance and diagnostic communications.\nSTIG Viewer - Application Security and\nDevelopment: V-222563 - Applications used for non-local maintenance must implement cryptographic mechanisms to protect the confidentiality of\nmaintenance and diagnostic communications.\nSTIG Viewer - Application Security and\n",
  "evidence": [
    {
      "id": "E1",
      "kind": "code",
      "summary": "Flagged code at src/streamlink/validate/_validators.py:535",
      "location": {
        "file": "src/streamlink/validate/_validators.py",
        "startLine": 530,
        "endLine": 540,
        "snippet": "    :raise ValidationError: If the input is not an :class:`lxml.etree.Element`\n    :raise ValidationError: On XPath evaluation error\n    \"\"\"\n\n    namespaces = dict(namespaces) if namespaces else {}\n    namespaces.setdefault(\"re\", \"http://exslt.org/regular-expressions\")\n\n    def transform_xpath(value):\n        validate(iselement, value)\n        try:\n            result = value.xpath("
      }
    },
    {
      "id": "rule:python:S5332",
      "kind": "rule",
      "summary": "SonarQube rule python:S5332"
    },
    {
      "id": "sonar",
      "kind": "sonar_issue",
      "summary": "LOW: Using HTTP protocol is insecure. Use HTTPS instead."
    },
    {
      "id": "E2",
      "kind": "code",
      "summary": "Setting default EXSLT regular expressions namespace URI string http://exslt.org/regular-expressions",
      "location": {
        "file": "src/streamlink/validate/_validators.py",
        "startLine": 530,
        "endLine": 540,
        "snippet": "    :raise ValidationError: If the input is not an :class:`lxml.etree.Element`\n    :raise ValidationError: On XPath evaluation error\n    \"\"\"\n\n    namespaces = dict(namespaces) if namespaces else {}\n    namespaces.setdefault(\"re\", \"http://exslt.org/regular-expressions\")\n\n    def transform_xpath(value):\n        validate(iselement, value)\n        try:\n            result = value.xpath("
      }
    },
    {
      "id": "E3",
      "kind": "git_blame",
      "summary": "Commit blame for the flagged line",
      "location": {
        "file": "src/streamlink/validate/_validators.py",
        "startLine": 535,
        "endLine": 535,
        "snippet": "    namespaces.setdefault(\"re\", \"http://exslt.org/regular-expressions\")"
      }
    }
  ]
}
~~~~
## Prosecution
~~~~json
{
  "caseId": "case-AaKYj7Smf69cmf-_Z1yG",
  "side": "prosecution",
  "claims": [
    "The string 'http://exslt.org/regular-expressions' is used solely as an XML namespace URI identifier for lxml XPath EXSLT regular expression evaluation.",
    "The string is not used to initiate network connections or transmit cleartext data over the network.",
    "Because no network request or transmission occurs, there is no security exposure or vulnerability to exploit."
  ],
  "evidenceRefs": [
    "E1",
    "E2"
  ]
}
~~~~
## Defense
~~~~json
{
  "caseId": "case-AaKYj7Smf69cmf-_Z1yG",
  "side": "defense",
  "claims": [
    "The string 'http://exslt.org/regular-expressions' uses the 'http://' scheme but is used solely as a hardcoded XML namespace URI identifier for lxml XPath evaluations, not to initiate a network connection or transmit data.",
    "No network traffic or unencrypted clear-text transmission occurs as a result of defining this XML namespace identifier.",
    "The security rule explicitly permits exceptions for well-known namespace URI authorities used in XML or similar formats."
  ],
  "evidenceRefs": [
    "E1",
    "E2",
    "rule:python:S5332",
    "sonar"
  ]
}
~~~~
## Ruling (judge)
~~~~json
{
  "caseId": "case-AaKYj7Smf69cmf-_Z1yG",
  "verdict": "SAFE",
  "pattern": "http-external",
  "confidence": 0.95,
  "reasoning": "The string 'http://exslt.org/regular-expressions' is used exclusively as an XML namespace URI identifier for lxml XPath evaluations. It is not used to establish network connections or transmit data, making this a standard false positive for cleartext protocol rules.",
  "citedPrecedents": []
}
~~~~
## Court log
- investigator `step.started`: investigator started
- investigator `step.completed`: case file with 5 evidence items
- prosecutor `step.started`: prosecutor started
- defender `step.started`: defender started
- prosecutor `step.completed`: prosecution: The string 'http://exslt.org/regular-expressions' is used solely as an XML namespace URI identifier for lxml XPath EXSLT regular expression evaluation.
- defender `step.completed`: defense: The string 'http://exslt.org/regular-expressions' uses the 'http://' scheme but is used solely as a hardcoded XML namespace URI identifier for lxml XPath evaluations, not to initiate a network connection or transmit data.
- judge `step.started`: judge started
- judge `ruling`: SAFE (0.95): http-external
- judge `step.completed`: ruled SAFE
## Tokens
- gemini-3.5-flash-lite: 15639 in / 516 out
- gemini-3.5-flash: 9030 in / 377 out
