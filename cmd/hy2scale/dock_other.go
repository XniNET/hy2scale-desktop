//go:build !darwin

package main

func setDockShown(bool) {}

func watchWheel() {}

func quitForSession() bool { return true }
