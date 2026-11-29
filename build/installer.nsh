; Personnalisation NSIS de Relay (electron-builder : nsis.include = build/installer.nsh).
; Fichier en UTF-8 AVEC BOM : indispensable pour les accents (installateur Unicode). Ne pas le réenregistrer sans BOM.
;
; Limites de NSIS : contrôles Windows natifs, pas de CSS ni d'animation. L'identité Relay passe par les images
; (build/installer*.bmp, générées par scripts/make-installer-art.mjs), les couleurs de l'en-tête et des pages
; d'accueil/fin, le texte en français et les pages ajoutées ci-dessous.

!macro customHeader
  ; Couleurs de src/index.css (--bg #07080c, --text #eef0f7) : en-tête et pages d'accueil/fin.
  ; Déjà définies par MUI/electron-builder à ce stade : on retire l'ancienne valeur avant de poser la nôtre.
  !ifdef MUI_BGCOLOR
    !undef MUI_BGCOLOR
  !endif
  !define MUI_BGCOLOR 07080C
  !ifdef MUI_TEXTCOLOR
    !undef MUI_TEXTCOLOR
  !endif
  !define MUI_TEXTCOLOR EEF0F7
  BrandingText "Relay"

  !ifndef BUILD_UNINSTALLER
    !include nsDialogs.nsh
    !include LogicLib.nsh

    ; 1 = coché, 0 = décoché. Vides tant que la page n'a pas été affichée (installation silencieuse = mise à jour).
    Var RelayDesktopChoice
    Var RelayStartChoice
    Var RelayDesktopCheck
    Var RelayStartCheck

    Function RelayShortcutsPage
      ${If} ${Silent}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "Raccourcis" "Choisissez où Relay doit apparaître."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateLabel} 0 0 100% 24u "Relay peut créer des raccourcis pour être lancé plus facilement."
      Pop $0
      ${NSD_CreateCheckbox} 0 34u 100% 12u "Créer un raccourci sur le Bureau"
      Pop $RelayDesktopCheck
      ${NSD_CreateCheckbox} 0 52u 100% 12u "Ajouter Relay au menu Démarrer"
      Pop $RelayStartCheck
      ${If} $RelayDesktopChoice != "0"
        ${NSD_Check} $RelayDesktopCheck
      ${EndIf}
      ${If} $RelayStartChoice != "0"
        ${NSD_Check} $RelayStartCheck
      ${EndIf}
      nsDialogs::Show
    FunctionEnd

    Function RelayShortcutsLeave
      ${NSD_GetState} $RelayDesktopCheck $RelayDesktopChoice
      ${NSD_GetState} $RelayStartCheck $RelayStartChoice
    FunctionEnd
  !endif
!macroend

; Page « Raccourcis » juste après le choix du dossier d'installation.
!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Page custom RelayShortcutsPage RelayShortcutsLeave
  !endif
!macroend

; electron-builder crée les deux raccourcis : on retire ceux que l'utilisateur a décochés.
; Jamais en mode silencieux : une mise à jour automatique ne touche pas aux raccourcis existants.
!macro customInstall
  ${ifNot} ${Silent}
    ${If} $RelayDesktopChoice == "0"
      Delete "$DESKTOP\Relay.lnk"
    ${EndIf}
    ${If} $RelayStartChoice == "0"
      Delete "$SMPROGRAMS\Relay.lnk"
    ${EndIf}
  ${endIf}
!macroend

; Désinstallation manuelle : propose de supprimer aussi les données (par défaut : « Non », elles sont conservées).
; Jamais pendant une mise à jour ni en mode silencieux.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${ifNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Supprimer aussi vos données Relay (bibliothèque, réglages, images en cache) ?$\r$\n$\r$\nChoisissez « Non » pour les conserver si vous comptez réinstaller Relay." IDNO relayKeepData
      RMDir /r "$APPDATA\nexora"
      relayKeepData:
    ${endIf}
  ${endIf}
!macroend
